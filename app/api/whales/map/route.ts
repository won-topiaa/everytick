import { liqMaps } from "@/features/perps/server/liqmap";
import { cachedJson } from "@/lib/server/memo";
import { live, matchSymbol } from "@/features/perps/server/live";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/**
 * A market's liquidation map across venues: now, or as it stood at `at` (seconds; the map held at or just before).
 * features/perps/model/liqmap.ts says what a map is.
 */
export async function GET(req: Request) {
  if (!allow("liqmap:" + clientIp(req), 1, 4, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  const q = new URL(req.url).searchParams;
  const symbol = matchSymbol(q.get("symbol") || "SOL");
  if (!live().list().some((m) => m.symbol === symbol)) return Response.json({ error: "unknown market" }, { status: 404 });
  const at = q.get("at") ? Number(q.get("at")) : null;
  if (at != null && !(Number.isFinite(at) && at > 1_600_000_000 && at < Date.now() / 1000 + 60)) return Response.json({ error: "bad time" }, { status: 400 });
  return cachedJson("liqmap:" + symbol + ":" + (at == null ? "" : Math.floor(at / 300)), at == null ? 2000 : 60_000, () => liqMaps().view(symbol, at));
}
