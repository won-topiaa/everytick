/**
 * Auto slippage: just enough tolerance for the move this token actually makes in the time a swap takes to
 * land, plus the route's own price impact. Measured from our tick tape: 2-second high/low ranges over the
 * last two minutes, 85th percentile. A tight tolerance is also what keeps sandwich bots out.
 */
import { openTape } from "./tokentape";

const FLOOR = 30, CAP = 1000;
export function autoSlippageBps(mint: string, impactPct: number): { bps: number; volBps: number | null } {
  const t = openTape(mint);
  const now = Date.now();
  const recent = t.prints.filter((p) => now - p.time < 120_000);
  let volBps: number | null = null;
  if (recent.length >= 4) {
    const buckets = new Map<number, { hi: number; lo: number }>();
    for (const p of recent) {
      const k = Math.floor(p.time / 2000);
      const b = buckets.get(k);
      if (b) { b.hi = Math.max(b.hi, p.price); b.lo = Math.min(b.lo, p.price); } else buckets.set(k, { hi: p.price, lo: p.price });
    }
    const ranges = [...buckets.values()].map((b) => (b.hi / b.lo - 1) * 10_000).sort((a, b) => a - b);
    volBps = ranges[Math.min(ranges.length - 1, Math.floor(ranges.length * 0.85))];
  }
  const impactBps = Math.abs(impactPct) * 10_000;
  // no tape yet (quiet or brand-new token): assume a memecoin-sized 2 s move
  const move = volBps ?? 150;
  const bps = Math.round(Math.min(CAP, Math.max(FLOOR, impactBps * 0.5 + move * 1.5 + 20)));
  return { bps, volBps: volBps == null ? null : Math.round(volBps) };
}
