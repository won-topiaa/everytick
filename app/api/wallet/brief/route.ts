import { MAX_BRIEFS, walletBriefs } from "@/features/wallet/server/brief";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/** The wallets a trader follows, each at a glance, from our own record (features/wallet/server/brief.ts). */
export async function GET(req: Request) {
  if (!allow("walletbrief:" + clientIp(req), 1, 1, 6)) return Response.json({ error: "rate limited" }, { status: 429 });
  const owners = (new URL(req.url).searchParams.get("owners") || "").split(",").filter((o) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(o)).slice(0, MAX_BRIEFS);
  if (!owners.length) return Response.json({ briefs: [] });
  return Response.json({ briefs: await walletBriefs(owners) }, { headers: { "cache-control": "public, max-age=0, s-maxage=5, stale-while-revalidate=30" } });
}
