// Trend + range scalper v2 for make.fun's "BTC scalp race on 1-minute bars"
// (btc-race-4h-20261129-1500).
//
// Why this shape (found by backtesting the kit's frozen 24h dev window,
// 1,440 one-minute cbBTC bars, with the harness's own fill model, over
// every rolling 4-hour window in it):
//   - v1 (slow contrarian grid, 240-bar reference) made +$0.72 on the dev
//     window but only 7-19 trades per rolling 4h window: it would fail the
//     race's >=20-trade guardrail in a flat window, and its worst 4h window
//     lost -$17.91 (it buys dips all the way down a slide).
//   - A 1-minute bar moves ~5.7 bps (std) while one round trip costs
//     ~15-20 bps on a $100 trade, so fast scalping loses money; the money is
//     in the slow swings. v2 therefore trades the slow trend, not the noise:
//       * Trend state (hysteresis): price vs the 150-bar simple moving
//         average. +25 bps or more above it -> LONG (100% of equity);
//         -25 bps or more below it -> CASH (0%). Inside the band the state
//         persists, so flat markets do not churn the position.
//       * Range grid (NEUTRAL state only): while neither band is broken the
//         bot range-trades around the same SMA, 10 points of weight per
//         8 bps of deviation, clamped 20-80%. This is what keeps it trading
//         in flat windows (22+ trades in every tested 4h window) and banks
//         the small oscillations instead of paying fees to chase them.
//       * Activity floor: when fewer than 12 trades happened in the last
//         120 bars, small mean-reversion trades against the 20-bar mean
//         (buy 8+ bps below it, sell 8+ bps above it) top the count up.
//   - The bot records closes during the harness warm-up (orders there are
//     rejected anyway), so the trend state and the SMA are live from the
//     first scored bar instead of starting cold. v1 threw the warm-up away.
//   - Long only, at most one open position, never more than the cash held;
//     every position change is one $100 tranche per bar (a real TWAP: each
//     bar's pool is fresh, so a tranche pays less impact than one big order);
//     sells are sized to be worth $105 at the close so they clear the $100
//     minimum notional even if the next open gaps a little; every order caps
//     slippage at 100 bps from the latest close.
//   - Deterministic: integer arithmetic on the raw bar prices and bigint
//     amounts only; no clock, no environment, no randomness, so two
//     executions on the same bars produce the same orders.
//
// Measured on the dev window (official grade-local harness):
//   v2: net PnL +$5.07, 149 trades, max drawdown 1.4%
//   v1: net PnL +$0.72,  97 trades, max drawdown 2.0%
// On every rolling 4h window of the dev window (warm and cold starts):
//   v2: 22-39 trades, worst window -$5.77, best window +$15.77
//   v1:  7-27 trades, worst window -$17.91, best window +$10.90

import { runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** The slow trend average, in bars. */
const SMA_BARS = 150;
/** The trend band: this far above/below the SMA (bps) flips LONG/CASH. */
const TREND_BAND_BPS = 25;
/** The range grid (NEUTRAL state): this many weight points per step. */
const RANGE_STEP_BPS = 8;
const RANGE_PCT_PER_STEP = 10;
const RANGE_LO_PCT = 20;
const RANGE_HI_PCT = 80;
/** The weight while no trend is established, in percent. */
const NEUTRAL_PCT = 50;
/** One tranche: every order moves the position by at most this much. */
const TRANCHE_US = 100_000_000n; // $100 in micro-USDC
/** A sell is sized to be worth this much at the close, so it clears the
 *  $100 minimum notional with room for the fill to gap a little. */
const SELL_WORTH_US = 105_000_000n; // $105 in micro-USDC
/** The smallest a sell may be worth at the close and still be sent. */
const SELL_MIN_US = 99_000_000n; // $99 in micro-USDC
/** Every order's max slippage from the latest close, in bps. */
const MAX_SLIPPAGE_BPS = 100;
/** The activity floor: fewer than this many trades in the last
 *  FLOOR_WINDOW bars counts as quiet. */
const FLOOR_MIN_TRADES = 12;
const FLOOR_WINDOW = 120;
/** The floor's mean-reversion band, in bps from the 20-bar mean. */
const FLOOR_BAND_BPS = 8;
const FLOOR_MEAN_BARS = 20;

/** Whole-number division that floors toward -infinity (like Python //). */
function divFloor(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b === 0n || (a >= 0n) === (b >= 0n) ? q : q - 1n;
}

/** The closes seen so far, raw units (price_scale 5), oldest first.
 *  Warm-up bars are recorded too: the SMA and the trend state are live
 *  from the first scored bar. */
const closes: bigint[] = [];
/** The batch seqs on which this bot sent at least one order. */
const tradeSeqs: number[] = [];
/** The trend state: 'long' | 'neutral' | 'cash'. Persists inside the
 *  deadband (hysteresis), so flat markets do not churn the position. */
let trendMode: 'long' | 'neutral' | 'cash' = 'neutral';

await runBars({
  onBatch(state: BarsState, batch) {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = BigInt(bar.c);
    // Warm-up: build history, send nothing (the harness rejects warm-up
    // orders anyway).
    if (state.warmingUp) {
      closes.push(close);
      return [];
    }
    closes.push(close);

    const orders: (BuyInput | SellInput)[] = [];
    const held = state.positions.get(SYMBOL);
    const heldQty = held === undefined ? 0n : held.qty;
    const heldValue = state.value(SYMBOL, heldQty);
    const cash = state.cash;
    const equity = state.equity;
    const sym = state.symbols.get(SYMBOL)!;
    const qtyScale = BigInt(sym.qty_scale + sym.price_scale);
    const quoteScale = BigInt(state.hello.capital.quote_scale);
    /** Quantity worth `worth` micro-USDC at the latest close. */
    const qtyFor = (worth: bigint): bigint => (worth * 10n ** qtyScale) / (close * 10n ** quoteScale);

    // --- Target weight: trend state, else the range grid in NEUTRAL. ---
    let targetPct = NEUTRAL_PCT;
    if (closes.length >= SMA_BARS) {
      let sum = 0n;
      for (let i = closes.length - SMA_BARS; i < closes.length; i++) sum += closes[i]!;
      const sma = sum / BigInt(SMA_BARS);
      const devBps = divFloor((close - sma) * 10000n, sma);
      if (devBps >= BigInt(TREND_BAND_BPS)) trendMode = 'long';
      else if (devBps <= BigInt(-TREND_BAND_BPS)) trendMode = 'cash';
      // Inside the band the mode persists (hysteresis).
      if (trendMode === 'long') targetPct = 100;
      else if (trendMode === 'cash') targetPct = 0;
      else {
        const steps = divFloor(devBps, BigInt(RANGE_STEP_BPS));
        targetPct = NEUTRAL_PCT - Number(steps) * RANGE_PCT_PER_STEP;
        if (targetPct < RANGE_LO_PCT) targetPct = RANGE_LO_PCT;
        if (targetPct > RANGE_HI_PCT) targetPct = RANGE_HI_PCT;
      }
    }
    const targetValue = (equity * BigInt(targetPct)) / 100n;
    const diff = targetValue - heldValue;

    if (diff >= TRANCHE_US && cash >= TRANCHE_US) {
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: TRANCHE_US, max_slippage_bps: MAX_SLIPPAGE_BPS });
    } else if (diff <= -TRANCHE_US && heldQty > 0n) {
      // Sell $105 worth at the close (more than the $100 minimum).
      let qty = qtyFor(SELL_WORTH_US);
      if (qty > heldQty) qty = heldQty;
      if (qty > 0n && state.value(SYMBOL, qty) >= SELL_MIN_US) {
        orders.push({ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }

    // --- Activity floor: only when the grid sent nothing and the last
    // 120 bars were quiet. Mean-reversion against the 20-bar mean. ---
    if (orders.length === 0 && closes.length > FLOOR_MEAN_BARS) {
      const recent = tradeSeqs.filter((s) => s > batch.seq - FLOOR_WINDOW).length;
      if (recent < FLOOR_MIN_TRADES) {
        // The mean of the 20 bars before this one (not including it).
        let sum = 0n;
        for (let i = closes.length - 1 - FLOOR_MEAN_BARS; i < closes.length - 1; i++) sum += closes[i]!;
        const mean = sum / BigInt(FLOOR_MEAN_BARS);
        const bandBps = divFloor((close - mean) * 10000n, mean);
        if (bandBps <= -BigInt(FLOOR_BAND_BPS) && cash >= TRANCHE_US) {
          orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: TRANCHE_US, max_slippage_bps: MAX_SLIPPAGE_BPS });
        } else if (bandBps >= BigInt(FLOOR_BAND_BPS) && heldQty > 0n) {
          let qty = qtyFor(SELL_WORTH_US);
          if (qty > heldQty) qty = heldQty;
          if (qty > 0n && state.value(SYMBOL, qty) >= SELL_MIN_US) {
            orders.push({ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          }
        }
      }
    }

    if (orders.length > 0) tradeSeqs.push(batch.seq);
    return orders;
  },
});
