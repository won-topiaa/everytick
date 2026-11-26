import { whales } from "@/features/perps/server/whales";
import { cachedJson } from "@/lib/server/memo";
import { ensureLiveMarkets, matchMarketSymbol } from "@/features/perps/server/marketlist";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { ROLE, WORKER_URL } from "@/lib/server/role";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!allow("whales:" + clientIp(req), 1, 4, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  const u = new URL(req.url);
  if (ROLE === "web") {
    try {
      const r = await fetch(WORKER_URL + u.pathname + u.search, { cache: "no-store", signal: AbortSignal.timeout(6000) });
      return new Response(await r.arrayBuffer(), { status: r.status, headers: { "content-type": r.headers.get("content-type") || "application/json" } });
    } catch { return Response.json({ error: "whale service unavailable" }, { status: 503 }); }
  }
  // ?only=events: the large moves on every market and nothing else, for the alerts and the Traders block (5 kB where
  // the whole view is 47 to 65 kB)
  if (u.searchParams.get("only") === "events") return cachedJson("whales:events", 1000, () => { const v = whales().view(null); return { allEvents: v.allEvents, updated: v.updated }; });
  const raw = u.searchParams.get("symbol");
  const markets = raw ? await ensureLiveMarkets() : [];
  const symbol = raw ? matchMarketSymbol(raw, markets) : null;
  if (raw && !markets.some((m) => m.symbol === symbol)) return Response.json({ error: "unknown market" }, { status: 404 });
  return cachedJson("whales:" + (symbol || ""), 1000, () => whales().view(symbol));
}
