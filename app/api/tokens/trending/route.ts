import { riskPass } from "@/features/workspace/tokencols";
import { trendingTokens } from "@/features/spot/server/tokens";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  if (!allow("tokens:" + clientIp(req), 2, 6, 30)) return Response.json({ error: "rate limited" }, { status: 429 });
  return Response.json(trendingTokens(riskPass(new URL(req.url).searchParams.get("risk"))), { headers: { "cache-control": "public, max-age=20" } });
}
