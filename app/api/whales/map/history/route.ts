import { liqMaps } from "@/features/perps/server/liqmap";
import { cachedJson } from "@/lib/server/memo";
import { forcedBetween } from "@/features/perps/server/liqstore";
import { ensureLiveMarkets, matchMarketSymbol } from "@/features/perps/server/marketlist";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { ROLE, WORKER_URL } from "@/lib/server/role";
export const dynamic = "force-dynamic";
/**
 * The map through time: dollars within 2, 5 and 10% of the mark at each moment held, and the closes taken as
 * liquidations in that stretch. `hours` back from now (1 to 8760), or `from` and `to` in seconds.
 */
export async function GET(req: Request) {
  if (!allow("liqhist:" + clientIp(req), 1, 2, 10)) return Response.json({ error: "rate limited" }, { status: 429 });
  const u = new URL(req.url);
  if (ROLE === "web") {
    try {
      const r = await fetch(WORKER_URL + u.pathname + u.search, { cache: "no-store", signal: AbortSignal.timeout(6000) });
      return new Response(await r.arrayBuffer(), { status: r.status, headers: { "content-type": r.headers.get("content-type") || "application/json" } });
    } catch { return Response.json({ error: "liquidation history unavailable" }, { status: 503 }); }
  }
  const q = u.searchParams;
  const markets = await ensureLiveMarkets();
  const symbol = matchMarketSymbol(q.get("symbol") || "SOL", markets);
  if (!markets.some((m) => m.symbol === symbol)) return Response.json({ error: "unknown market" }, { status: 404 });
  const now = Math.floor(Date.now() / 1000);
  const hours = Math.min(8760, Math.max(1, Number(q.get("hours")) || 24));
  const to = Math.min(now, Number(q.get("to")) || now), from = Number(q.get("from")) || to - hours * 3600;
  if (!(from < to)) return Response.json({ error: "bad range" }, { status: 400 });
  return cachedJson("liqhist:" + symbol + ":" + Math.floor(from / 300) + ":" + Math.floor(to / 300), 30_000, () => ({ symbol, from, to, points: liqMaps().series(symbol, from, to), forced: forcedBetween(symbol, from, to, 200) }));
}
