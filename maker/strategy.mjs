/**
 * Everytick Maker: the quoting decision, with no I/O.
 *
 * One two-sided post-only quote per market around the mark. Inventory skews both prices toward flat and
 * shrinks the side that would add to it. The quote stands down when the price moves too fast, when the
 * venue's mark and index disagree, when the market is closed, or when the account has lost its limit.
 */

/** @typedef {{ spreadBps: number, sizeUsd: number, maxInventoryUsd: number, maxLossUsd: number, skewBps: number, pauseMoveBps: number, pauseWindowSec: number, maxOracleGapBps: number, requoteBps: number, minQuoteLifeSec: number }} Params */

export const DEFAULTS = Object.freeze({
  spreadBps: 8,          // each side's distance from mark
  sizeUsd: 500,          // per side
  maxInventoryUsd: 2000, // stop adding beyond this position
  maxLossUsd: 100,       // realized + unrealized, since start
  skewBps: 6,            // shift at full inventory
  pauseMoveBps: 60,      // stand down if the mark moves this much within the window
  pauseWindowSec: 60,
  maxOracleGapBps: 50,   // stand down if mark and index disagree by more
  requoteBps: 2,         // move resting quotes only when the target drifts this far
  minQuoteLifeSec: 3,    // never cancel a quote younger than this (points need resting time)
});

/** Points pay only inside this distance; quotes are clamped into it. */
export const MAX_SPREAD_BPS = 30;
export const MIN_SPREAD_BPS = 2;

export function clampParams(p = {}) {
  const n = (v, d, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
  return {
    spreadBps: n(p.spreadBps, DEFAULTS.spreadBps, MIN_SPREAD_BPS, MAX_SPREAD_BPS),
    sizeUsd: n(p.sizeUsd, DEFAULTS.sizeUsd, 10, 100_000),
    maxInventoryUsd: n(p.maxInventoryUsd, DEFAULTS.maxInventoryUsd, 10, 1_000_000),
    maxLossUsd: n(p.maxLossUsd, DEFAULTS.maxLossUsd, 1, 1_000_000),
    skewBps: n(p.skewBps, DEFAULTS.skewBps, 0, 50),
    pauseMoveBps: n(p.pauseMoveBps, DEFAULTS.pauseMoveBps, 5, 1000),
    pauseWindowSec: n(p.pauseWindowSec, DEFAULTS.pauseWindowSec, 5, 3600),
    maxOracleGapBps: n(p.maxOracleGapBps, DEFAULTS.maxOracleGapBps, 5, 1000),
    requoteBps: n(p.requoteBps, DEFAULTS.requoteBps, 0.5, 20),
    minQuoteLifeSec: n(p.minQuoteLifeSec, DEFAULTS.minQuoteLifeSec, 1, 60),
  };
}

function roundTo(px, tick, dir) {
  if (!(tick > 0)) return px;
  const n = px / tick;
  const r = dir < 0 ? Math.floor(n + 1e-9) : Math.ceil(n - 1e-9);
  return +(r * tick).toFixed(12);
}

/**
 * @param {{ mark: number, index?: number|null, tick: number, lot?: number, positionBase: number, pnlUsd: number, open: boolean, history: { t: number, px: number }[], now: number }} s
 * @param {Params} p
 * @returns {{ action: "quote", bid: { px: number, base: number }|null, ask: { px: number, base: number }|null, reason: string } | { action: "pause"|"stop", reason: string }}
 */
export function decide(s, p) {
  if (!(s.mark > 0)) return { action: "pause", reason: "no price" };
  if (s.pnlUsd <= -p.maxLossUsd) return { action: "stop", reason: "loss limit reached" };
  if (!s.open) return { action: "pause", reason: "market closed" };
  if (s.index != null && s.index > 0 && Math.abs(s.mark / s.index - 1) * 1e4 > p.maxOracleGapBps) return { action: "pause", reason: "mark and index disagree" };
  const window = s.history.filter((h) => s.now - h.t <= p.pauseWindowSec && h.px > 0);
  if (window.length) {
    const hi = Math.max(...window.map((h) => h.px), s.mark);
    const lo = Math.min(...window.map((h) => h.px), s.mark);
    if ((hi / lo - 1) * 1e4 > p.pauseMoveBps) return { action: "pause", reason: "price moving fast" };
  }
  const invUsd = s.positionBase * s.mark;
  const fill = Math.max(-1, Math.min(1, invUsd / p.maxInventoryUsd)); // +1 = fully long
  // shift both prices against the inventory so the reducing side is more likely to fill
  const shift = -fill * p.skewBps;
  const bidBps = p.spreadBps - shift; // long → bid further away
  const askBps = p.spreadBps + shift; // long → ask closer
  const bidPx = roundTo(s.mark * (1 - Math.max(MIN_SPREAD_BPS, Math.min(MAX_SPREAD_BPS, bidBps)) / 1e4), s.tick, -1);
  const askPx = roundTo(s.mark * (1 + Math.max(MIN_SPREAD_BPS, Math.min(MAX_SPREAD_BPS, askBps)) / 1e4), s.tick, +1);
  const lot = s.lot > 0 ? s.lot : 0;
  const baseOf = (usd, px) => {
    const raw = usd / px;
    if (!(lot > 0)) return raw;
    const dec = Math.max(0, Math.min(12, Math.round(-Math.log10(lot))));
    return +(Math.floor(raw / lot + 1e-9) * lot).toFixed(dec);
  };
  // the side that adds to inventory shrinks as inventory grows and stops at the limit
  const room = (side) => {
    const adding = side === "bid" ? invUsd >= 0 : invUsd <= 0;
    if (!adding) return p.sizeUsd;
    const left = p.maxInventoryUsd - Math.abs(invUsd);
    return Math.max(0, Math.min(p.sizeUsd, left));
  };
  const bidBase = baseOf(room("bid"), bidPx);
  const askBase = baseOf(room("ask"), askPx);
  return {
    action: "quote",
    bid: bidBase > 0 ? { px: bidPx, base: bidBase } : null,
    ask: askBase > 0 ? { px: askPx, base: askBase } : null,
    reason: Math.abs(fill) >= 1 ? "inventory full on one side" : "quoting",
  };
}

/**
 * Whether resting quotes should be replaced by the target. Young quotes stay (resting time is what earns),
 * unless they would now cross or sit beyond the paid band.
 * @param {{ bid: { px: number, base: number }|null, ask: { px: number, base: number }|null, placedAt: number }|null} resting
 */
export function needsRequote(resting, target, mark, p, now) {
  if (!resting) return true;
  const crossed = (resting.bid && resting.bid.px >= mark) || (resting.ask && resting.ask.px <= mark);
  const far = (q, side) => q && (side === "bid" ? (mark - q.px) / mark : (q.px - mark) / mark) * 1e4 > MAX_SPREAD_BPS;
  if (crossed || far(resting.bid, "bid") || far(resting.ask, "ask")) return true;
  if (now - resting.placedAt < p.minQuoteLifeSec) return false;
  const drift = (a, b) => {
    if (!a && !b) return 0;
    if (!a || !b) return Infinity;
    return Math.abs(a.px / b.px - 1) * 1e4 + (Math.abs(a.base - b.base) / Math.max(a.base, b.base) > 0.2 ? Infinity : 0);
  };
  return Math.max(drift(resting.bid, target.bid), drift(resting.ask, target.ask)) > p.requoteBps;
}

/** One minute's quote sample for points, or null when not both sides are up. */
export function sample(resting, mark, market, now) {
  if (!resting?.bid || !resting?.ask || !(mark > 0)) return null;
  return {
    time: Math.floor(now / 60) * 60, market, mark,
    bidPx: resting.bid.px, askPx: resting.ask.px,
    bidUsd: resting.bid.px * resting.bid.base, askUsd: resting.ask.px * resting.ask.base,
  };
}
