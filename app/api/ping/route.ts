import { ROLE } from "@/lib/server/role";
import { loopLag } from "@/lib/server/looplag";
import { live } from "@/features/perps/server/live";
export const dynamic = "force-dynamic";
/** Liveness for the watchdog and the load test: no upstream calls, answers as fast as the event loop allows. */
export function GET() {
  let sol: number | null = null, markets = 0;
  if (ROLE !== "worker") {
    try { const hub = live(); markets = hub.markets.size; const m = hub.markets.get("SOL"); sol = m?.mark ?? m?.mid ?? m?.oracle ?? null; } catch { /* hub starting */ }
  }
  const mem = process.memoryUsage();
  return Response.json({ ok: true, role: ROLE, up: Math.round(process.uptime()), lag: loopLag(), rssMb: Math.round(mem.rss / 1048576), heapMb: Math.round(mem.heapUsed / 1048576), markets, sol, standby: process.env.ET_STANDBY === "1", time: Date.now() }, { headers: { "cache-control": "no-store" } });
}
