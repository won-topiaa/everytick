import { liqMaps } from "@/features/perps/server/liqmap";
import { cachedJson } from "@/lib/server/memo";
import { ensureLiveMarkets, matchMarketSymbol } from "@/features/perps/server/marketlist";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { ROLE, WORKER_URL } from "@/lib/server/role";
export const dynamic = "force-dynamic";
/**
 * A market's liquidation map across venues: now, or as it stood at `at` (seconds; the map held at or just before).
 * features/perps/model/liqmap.ts says what a map is.
 */
export async function GET(req: Request) {
  if (!allow("liqmap:" + clientIp(req), 1, 4, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  const u = new URL(req.url);
  if (ROLE === "web") {
    try {
      const r = await fetch(WORKER_URL + u.pathname + u.search, { cache: "no-store", signal: AbortSignal.timeout(6000) });
      return new Response(await r.arrayBuffer(), { status: r.status, headers: { "content-type": r.headers.get("content-type") || "application/json" } });
    } catch { return Response.json({ error: "liquidation map unavailable" }, { status: 503 }); }
  }
  const q = u.searchParams;
  const markets = await ensureLiveMarkets();
  const symbol = matchMarketSymbol(q.get("symbol") || "SOL", markets);
  if (!markets.some((m) => m.symbol === symbol)) return Response.json({ error: "unknown market" }, { status: 404 });
  const at = q.get("at") ? Number(q.get("at")) : null;
  if (at != null && !(Number.isFinite(at) && at > 1_600_000_000 && at < Date.now() / 1000 + 60)) return Response.json({ error: "bad time" }, { status: 400 });
  return cachedJson("liqmap:" + symbol + ":" + (at == null ? "" : Math.floor(at / 300)), at == null ? 2000 : 60_000, () => liqMaps().view(symbol, at));
}
