import { preIpoBook } from "@/features/markets/server/preipo";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/** Pre-IPO company tokens (PreStocks) and the collectibles token: { preipo: [...], cards, at }. */
export async function GET(req: Request) {
  if (!allow("tokens:" + clientIp(req), 2, 6, 30)) return Response.json({ error: "rate limited" }, { status: 429 });
  try { return Response.json(await preIpoBook(), { headers: { "cache-control": "public, max-age=20" } }); }
  catch { return Response.json({ preipo: [], cards: null, at: 0 }, { status: 503, headers: { "cache-control": "no-store" } }); }
}
