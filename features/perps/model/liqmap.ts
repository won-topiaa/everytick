/**
 * The liquidation map: where open positions are forced closed, as dollars at each price. One map for a market
 * across the venues it trades on, and the same map kept through time so a past moment can be looked at again.
 *
 * Prices are put on one fixed grid: cell i holds liquidation prices from e^(i·STEP) up to e^((i+1)·STEP), half a
 * percent wide everywhere. The grid does not move with the mark, so a cluster at $60 an hour ago and at $60 now
 * is the same cell, and two maps can be laid over each other or subtracted.
 *
 * Only a level on its own side of the mark is a level: a long is liquidated below the mark and a short above it.
 * One on the wrong side is an account already past its margin (or an estimate that is off) and is left out.
 * Pure.
 */
export const STEP = 0.005;
export type LiqVenue = "phoenix" | "jupiter";
export const LIQ_VENUES: LiqVenue[] = ["phoenix", "jupiter"];
export interface LiqLevel { venue: LiqVenue; side: "long" | "short"; notional: number; liq: number | null }
/** [cell, dollars of longs liquidated there, dollars of shorts] */
export type Cell = [number, number, number];
export interface VenueSide { longUsd: number; shortUsd: number; positions: number; levels: number }
export interface LiqMap {
  symbol: string; time: number; mark: number;
  /** each venue's open positions in dollars, and how many of them have a level on the map */
  venues: Partial<Record<LiqVenue, VenueSide>>;
  /** each venue's levels by cell, ascending */
  cells: Partial<Record<LiqVenue, Cell[]>>;
}
export const cellOf = (price: number) => Math.floor(Math.log(price) / STEP);
export const cellLow = (i: number) => Math.exp(i * STEP);
const round = (v: number) => Math.round(v);

export function buildMap(symbol: string, time: number, mark: number, levels: LiqLevel[]): LiqMap {
  const venues: LiqMap["venues"] = {}, grid = new Map<LiqVenue, Map<number, [number, number]>>();
  for (const l of levels) {
    if (!(l.notional > 0)) continue;
    const v = (venues[l.venue] ??= { longUsd: 0, shortUsd: 0, positions: 0, levels: 0 });
    v.positions += 1;
    if (l.side === "long") v.longUsd += l.notional; else v.shortUsd += l.notional;
    if (l.liq == null || !(l.liq > 0) || (l.side === "long" ? l.liq >= mark : l.liq <= mark)) continue;
    v.levels += 1;
    const g = grid.get(l.venue) || new Map<number, [number, number]>();
    grid.set(l.venue, g);
    const c = g.get(cellOf(l.liq)) || [0, 0];
    c[l.side === "long" ? 0 : 1] += l.notional;
    g.set(cellOf(l.liq), c);
  }
  const cells: LiqMap["cells"] = {};
  for (const [venue, g] of grid) cells[venue] = [...g.entries()].sort((a, b) => a[0] - b[0]).map(([i, [l, s]]) => [i, round(l), round(s)]);
  for (const v of Object.values(venues)) { v.longUsd = round(v.longUsd); v.shortUsd = round(v.shortUsd); }
  return { symbol, time, mark, venues, cells };
}

/** the venues' cells as one list (all of them, or those named) */
export function mergedCells(map: LiqMap, only?: LiqVenue[]): Cell[] {
  const sum = new Map<number, [number, number]>();
  for (const venue of only || LIQ_VENUES) for (const [i, l, s] of map.cells[venue] || []) { const c = sum.get(i) || [0, 0]; c[0] += l; c[1] += s; sum.set(i, c); }
  return [...sum.entries()].sort((a, b) => a[0] - b[0]).map(([i, [l, s]]) => [i, l, s]);
}

/**
 * Dollars forced closed if the price moved `pct` from `mark` (the map's own unless given): longs by a fall,
 * shorts by a rise. A cell counts when its low edge is inside the move.
 */
export function within(map: LiqMap, pct: number, only?: LiqVenue[], mark = map.mark): { longs: number; shorts: number } {
  const down = cellOf(mark * (1 - pct)), up = cellOf(mark * (1 + pct)), at = cellOf(mark);
  let longs = 0, shorts = 0;
  for (const [i, l, s] of mergedCells(map, only)) { if (i >= down && i <= at) longs += l; if (i >= at && i <= up) shorts += s; }
  return { longs, shorts };
}

/** the map drawn: `n` equal price steps across ±`span` of the mark (wider when levels sit further out, to 95%) */
export interface Bar { lo: number; hi: number; longUsd: number; shortUsd: number }
export function bars(map: LiqMap, n = 40, minSpan = 0.25, only?: LiqVenue[]): { bars: Bar[]; lo: number; hi: number } {
  const cells = mergedCells(map, only), mark = map.mark;
  let span = mark * minSpan;
  // nine tenths of the dollars decide the width: one far level does not flatten the rest into the middle
  const far = cells.map(([i, l, s]) => ({ d: Math.abs(cellLow(i + 0.5) - mark), usd: l + s })).sort((a, b) => a.d - b.d);
  const total = far.reduce((k, x) => k + x.usd, 0);
  let acc = 0;
  for (const x of far) { acc += x.usd; span = Math.max(span, x.d * 1.08); if (acc >= total * 0.9) break; }
  span = Math.min(span, mark * 0.95);
  const lo = mark - span, hi = mark + span, w = (hi - lo) / n;
  const out: Bar[] = Array.from({ length: n }, (_, k) => ({ lo: lo + k * w, hi: lo + (k + 1) * w, longUsd: 0, shortUsd: 0 }));
  for (const [i, l, s] of cells) {
    const p = cellLow(i + 0.5);
    if (p < lo || p >= hi) continue;
    const b = out[Math.min(n - 1, Math.floor((p - lo) / w))];
    b.longUsd += l; b.shortUsd += s;
  }
  return { bars: out, lo, hi };
}

/**
 * History is kept whole for `fullDays` and then one map an hour. Given the times held for a market (seconds,
 * ascending), the ones to drop: older than that and not the first of their hour.
 */
export function thinned(times: number[], now: number, fullDays = 30): number[] {
  const cut = now - fullDays * 86_400, drop: number[] = [];
  let hour = -1;
  for (const t of times) {
    if (t >= cut) break;
    const h = Math.floor(t / 3600);
    if (h === hour) drop.push(t); else hour = h;
  }
  return drop;
}

/**
 * Positions that were there and are gone, at a price past their level: taken as liquidated. Neither venue says
 * so itself, so this is an inference and is called one wherever it is shown. `lo` and `hi`: how far the mark went
 * between the two readings. A level is "reached" within `slack` of it (the estimate's own error).
 */
export interface Held { key: string; venue: LiqVenue; symbol: string; side: "long" | "short"; notional: number; liq: number | null; trader: string }
export interface Forced { time: number; venue: LiqVenue; symbol: string; side: "long" | "short"; notional: number; liq: number; mark: number; trader: string }
export function forcedCloses(before: Held[], after: Map<string, number>, range: (symbol: string) => { lo: number; hi: number } | null, time: number, slack = 0.003): Forced[] {
  const out: Forced[] = [];
  for (const p of before) {
    if (p.liq == null || !(p.notional > 0)) continue;
    const left = after.get(p.key) || 0;
    if (left > p.notional * 0.1) continue;
    const r = range(p.symbol);
    if (!r) continue;
    const reached = p.side === "long" ? r.lo <= p.liq * (1 + slack) : r.hi >= p.liq * (1 - slack);
    if (reached) out.push({ time, venue: p.venue, symbol: p.symbol, side: p.side, notional: round(p.notional - left), liq: p.liq, mark: p.side === "long" ? r.lo : r.hi, trader: p.trader });
  }
  return out;
}
