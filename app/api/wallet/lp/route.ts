/** A wallet's liquidity positions, in one token's pools (?mint=) or all: GET /api/wallet/lp?owner=&mint=&also=<position,…>&fresh=1 */
import { walletLp } from "@/features/earn/server/lpmove";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const headers = { "cache-control": "no-store" };

export async function GET(req: Request) {
  if (!allow("wlp:" + clientIp(req), 1, 2, 10)) return Response.json({ error: "rate limited" }, { status: 429, headers });
  const q = new URL(req.url).searchParams;
  const owner = q.get("owner") || "", mint = q.get("mint") || "";
  if (!ADDRESS.test(owner) || (mint && !ADDRESS.test(mint))) return Response.json({ error: "bad request" }, { status: 400, headers });
  const also = (q.get("also") || "").split(",").filter((a) => ADDRESS.test(a)).slice(0, 4);
  try { return Response.json(await walletLp(owner, mint || null, also, q.get("fresh") === "1"), { headers }); }
  catch { return Response.json({ error: "unavailable" }, { status: 503, headers }); }
}
