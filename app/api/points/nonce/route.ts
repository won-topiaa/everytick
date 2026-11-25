import { issueNonce } from "@/features/points/server/auth-issue";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!allow("nonce:" + clientIp(req), 1, 2, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  const address = new URL(req.url).searchParams.get("wallet") || "";
  const { nonce, message } = issueNonce(address);
  return Response.json({ nonce, message }, { headers: { "cache-control": "no-store" } });
}
