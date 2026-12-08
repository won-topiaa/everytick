import { allow, clientIp } from "@/lib/server/ratelimit";
import { payoutsView, referralView, syncWallet, totals } from "@/features/points/server/db";
import { REF_SHARE_BPS } from "@/features/spot/server/swap";
import { sessionFrom } from "@/features/points/server/http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!allow("pme:" + clientIp(req), 1, 2, 12)) return Response.json({ error: "rate limited" }, { status: 429 });
  const pubkey = sessionFrom(req);
  if (!pubkey) return Response.json({ signedIn: false });
  // The wallet's new fills come from Phoenix's API, which often answers this host 429 now: the board waited on it
  // every time it opened (owner, 16 Nov: "points is too slow"). It waits at most 0.8 s; a sync that takes longer
  // finishes in the background and the next look shows it (every wallet is also synced on a schedule).
  await Promise.race([syncWallet(pubkey).catch(() => undefined), new Promise((ok) => setTimeout(ok, 800))]);
  const summary = totals(pubkey);
  const referral = { ...referralView(pubkey), fees: payoutsView(pubkey), shareBps: REF_SHARE_BPS };
  return Response.json({ signedIn: true, wallet: pubkey, ...summary, referral });
}
