import { historySpan, ticksBetween, venueTicksBetween } from "@/features/perps/server/markethistory";
import { cachedJson } from "@/lib/server/memo";
import { live, matchSymbol } from "@/features/perps/server/live";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/**
 * A market through time (features/perps/server/markethistory.ts): mark, oracle, funding, open interest and volume
 * every five minutes, and each venue's funding or borrow every hour. `hours` back from now (1 to 8760).
 */
export async function GET(req: Request) {
  if (!allow("mkthist:" + clientIp(req), 1, 2, 10)) return Response.json({ error: "rate limited" }, { status: 429 });
  const q = new URL(req.url).searchParams;
  const symbol = matchSymbol(q.get("symbol") || "SOL");
  if (!live().list().some((m) => m.symbol === symbol)) return Response.json({ error: "unknown market" }, { status: 404 });
  const hours = Math.min(8760, Math.max(1, Number(q.get("hours")) || 24)), to = Math.floor(Date.now() / 1000), from = to - hours * 3600;
  return cachedJson("mkthist:" + symbol + ":" + hours + ":" + Math.floor(to / 300), 60_000, () => ({ symbol, from, to, held: historySpan(symbol), points: ticksBetween(symbol, from, to), venues: venueTicksBetween(symbol, from, to) }));
}
