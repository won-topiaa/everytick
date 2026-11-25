/**
 * Execution algorithms, as pure decisions.
 *
 * Each algo is a function from "what I know now" to "what to do next". Nothing here talks to a venue, a wallet or
 * a clock: the runner feeds a snapshot in and carries the actions out. That keeps the rules testable and the same
 * for every venue an adapter exists for.
 *
 * - Chase: a post-only limit that joins the best bid (buy) or ask (sell) and follows it when the market moves
 *   away, until it is filled. The point is to be filled as a maker instead of crossing the spread.
 * - Swarm: one large order as many small resting ones, with random sizes at random prices inside a band and
 *   random moments inside a window, so no single print or level shows the whole size.
 * - Scale: one size as a ladder of limit orders between two prices.
 */
export type Side = "long" | "short";

const round = (v: number, step: number) => (step > 0 ? Math.round(v / step) * step : v);
const fix = (v: number, dp: number) => Number(v.toFixed(Math.max(0, Math.min(12, dp))));
const dpOf = (step: number) => { if (!(step > 0)) return 6; let d = 0, s = step; while (d < 12 && Math.abs(Math.round(s) - s) > 1e-9) { s *= 10; d += 1; } return d; };
export const toTick = (price: number, tick: number) => fix(round(price, tick), dpOf(tick));

// ---- Chase -----------------------------------------------------------------------------------------------
export interface ChaseSpec {
  side: Side; size: number;
  /** give up when the touch has moved this far (fraction) from where the chase began; null = follow anywhere */
  maxMove: number | null;
  /** give up after this long */
  timeoutMs: number;
  /** never re-price more often than this */
  minGapMs: number;
}
export interface ChaseState {
  phase: "idle" | "placing" | "working" | "done";
  price: number | null;        // where our order rests (or is being placed)
  startRef: number | null;     // the touch when the chase began
  filled: number;
  replaces: number;
  startedAt: number; lastActionAt: number;
  outcome: null | "filled" | "timeout" | "too-far" | "stopped";
}
/** our working order as the account shows it, or null when no order of ours rests at the price we chose */
export interface WorkingOrder { price: number; remaining: number }
export interface ChaseSnap { now: number; bid: number | null; ask: number | null; tick: number; order: WorkingOrder | null }
export type ChaseAction =
  | { type: "place"; price: number; size: number }
  | { type: "move"; from: number; price: number; size: number }
  | { type: "cancel"; price: number }
  | null;

export function chaseStart(now: number): ChaseState {
  return { phase: "idle", price: null, startRef: null, filled: 0, replaces: 0, startedAt: now, lastActionAt: 0, outcome: null };
}
/** How long an order may take to show up in the account after it was sent before we stop waiting for it. */
const SEEN_WITHIN_MS = 9000;

export function chaseStep(spec: ChaseSpec, st: ChaseState, snap: ChaseSnap): { state: ChaseState; action: ChaseAction } {
  if (st.phase === "done") return { state: st, action: null };
  const touch = spec.side === "long" ? snap.bid : snap.ask;
  const end = (outcome: ChaseState["outcome"]): { state: ChaseState; action: ChaseAction } =>
    ({ state: { ...st, phase: "done", outcome }, action: snap.order && st.price != null ? { type: "cancel", price: st.price } : null });

  if (snap.now - st.startedAt > spec.timeoutMs) return end("timeout");
  const ref = st.startRef ?? touch;
  if (spec.maxMove != null && ref && touch && Math.abs(touch - ref) / ref > spec.maxMove) return end("too-far");

  if (st.phase === "idle") {
    if (!touch || snap.now - st.lastActionAt < spec.minGapMs) return { state: st, action: null };
    const price = toTick(touch, snap.tick), size = spec.size - st.filled;
    if (!(size > 0)) return { state: { ...st, phase: "done", outcome: "filled" }, action: null };
    return { state: { ...st, phase: "placing", price, startRef: ref ?? touch, lastActionAt: snap.now }, action: { type: "place", price, size } };
  }
  if (st.phase === "placing") {
    if (snap.order) return { state: { ...st, phase: "working", filled: Math.max(st.filled, spec.size - snap.order.remaining) }, action: null };
    // never showed up: the send failed, or it was rejected for crossing. Start again from the current touch.
    if (snap.now - st.lastActionAt > SEEN_WITHIN_MS) return { state: { ...st, phase: "idle", price: null }, action: null };
    return { state: st, action: null };
  }
  // working
  if (!snap.order) return { state: { ...st, phase: "done", outcome: "filled", filled: spec.size }, action: null };
  const filled = Math.max(st.filled, spec.size - snap.order.remaining);
  const next = { ...st, filled };
  if (!touch || st.price == null || snap.now - st.lastActionAt < spec.minGapMs) return { state: next, action: null };
  const target = toTick(touch, snap.tick);
  // only ever follow the market away from us; when it comes to us we are already at the front
  const away = spec.side === "long" ? target > st.price + snap.tick / 2 : target < st.price - snap.tick / 2;
  if (!away) return { state: next, action: null };
  return { state: { ...next, phase: "placing", price: target, replaces: st.replaces + 1, lastActionAt: snap.now }, action: { type: "move", from: st.price, price: target, size: snap.order.remaining } };
}

// ---- Swarm -----------------------------------------------------------------------------------------------
export interface SwarmSpec { total: number; from: number; to: number; count: number; durationMs: number; tick: number; lotDp: number }
export interface SwarmOrder { at: number; price: number; size: number }
/** rng: () => [0,1). Sizes vary ±50 % around the mean and always add up to exactly `total`. */
export function swarmPlan(spec: SwarmSpec, rng: () => number = Math.random): SwarmOrder[] {
  const n = Math.max(2, Math.min(60, Math.floor(spec.count)));
  const lo = Math.min(spec.from, spec.to), hi = Math.max(spec.from, spec.to);
  const lot = Math.pow(10, -spec.lotDp);
  const weights = Array.from({ length: n }, () => 0.5 + rng());
  const sum = weights.reduce((a, b) => a + b, 0);
  let left = spec.total;
  const out: SwarmOrder[] = [];
  for (let i = 0; i < n; i++) {
    const want = i === n - 1 ? left : Math.floor((spec.total * weights[i]) / sum / lot) * lot;
    const size = fix(Math.max(0, Math.min(left, want)), spec.lotDp);
    left = fix(left - size, spec.lotDp);
    out.push({ at: Math.floor(rng() * spec.durationMs), price: toTick(lo + rng() * (hi - lo), spec.tick), size });
  }
  return out.filter((o) => o.size > 0).sort((a, b) => a.at - b.at);
}

// ---- Scale -----------------------------------------------------------------------------------------------
/** tilt: "flat" = equal sizes; "far" = more size further from the first price; "near" = more at the first price. */
export function scalePlan(spec: { total: number; from: number; to: number; count: number; tick: number; lotDp: number; tilt?: "flat" | "far" | "near" }): { price: number; size: number }[] {
  const n = Math.max(2, Math.min(40, Math.floor(spec.count)));
  const lot = Math.pow(10, -spec.lotDp);
  const w = Array.from({ length: n }, (_, i) => (spec.tilt === "far" ? 1 + i : spec.tilt === "near" ? n - i : 1));
  const sum = w.reduce((a, b) => a + b, 0);
  let left = spec.total;
  return w.map((wi, i) => {
    const size = fix(i === n - 1 ? left : Math.floor((spec.total * wi) / sum / lot) * lot, spec.lotDp);
    left = fix(left - size, spec.lotDp);
    return { price: toTick(spec.from + ((spec.to - spec.from) * i) / (n - 1), spec.tick), size };
  }).filter((o) => o.size > 0);
}

/** A seeded generator for tests and for showing the same preview twice. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
