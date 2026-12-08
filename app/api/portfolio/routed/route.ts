import { routedOf } from "@/features/house/server/routed";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/**
 * The Phoenix orders a wallet sent through everytick (their signatures and when): which of the wallet's Phoenix fills
 * the Portfolio counts as everytick trades (features/portfolio/model/etpnl.ts). Public chain data of that wallet.
 */
export async function GET(req: Request) {
  if (!allow("pfrouted:" + clientIp(req), 1, 1, 6)) return Response.json({ error: "rate limited" }, { status: 429 });
  const owner = new URL(req.url).searchParams.get("owner") || "";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner)) return Response.json({ error: "bad owner" }, { status: 400 });
  return Response.json({ owner, phoenix: routedOf(owner) }, { headers: { "cache-control": "no-store" } });
}
