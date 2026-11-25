import { earnAccount } from "@/features/earn/server/lend/all";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
/** ?wallet= : what that wallet has supplied, borrowed, put in vaults and staked. */
export async function GET(req: Request) {
  const wallet = new URL(req.url).searchParams.get("wallet") || "";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) return Response.json({ error: "wallet" }, { status: 400, headers });
  if (!allow("lendpos:" + clientIp(req), 1, 1, 10)) return Response.json({ error: "Too many requests. Wait a moment." }, { status: 429, headers });
  try { return Response.json(await earnAccount(wallet), { headers }); }
  catch (e) { return Response.json({ error: String((e as Error).message).slice(0, 160) }, { status: 503, headers }); }
}
