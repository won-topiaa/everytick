/**
 * Event-loop delay: the one number that says whether this process can answer right now. Sampled by Node's
 * histogram (20 ms resolution); each read reports the window since the previous read (at least 5 s).
 */
import { monitorEventLoopDelay } from "node:perf_hooks";
const g = globalThis as unknown as { __etLag?: { h: ReturnType<typeof monitorEventLoopDelay>; at: number; last: { p50: number; p99: number; max: number } } };
function state() {
  if (!g.__etLag) { const h = monitorEventLoopDelay({ resolution: 20 }); h.enable(); g.__etLag = { h, at: Date.now(), last: { p50: 0, p99: 0, max: 0 } }; }
  return g.__etLag;
}
export function loopLag() {
  const s = state();
  const ms = (n: number) => Math.max(0, Math.round(n / 1e6 - 20));
  const cur = { p50: ms(s.h.percentile(50)), p99: ms(s.h.percentile(99)), max: ms(s.h.max) };
  if (Date.now() - s.at > 5000) { s.last = cur; s.h.reset(); s.at = Date.now(); }
  return { p50: Math.max(cur.p50, 0), p99: Math.max(cur.p99, s.last.p99), max: Math.max(cur.max, s.last.max) };
}
state();
