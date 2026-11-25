import { Busy, walletHistory } from "@/features/wallet/server/history";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/** A wallet's recent trades and the profit it has taken (features/wallet/server/history.ts). */
export async function GET(req: Request) {
  if (!allow("wallethist:" + clientIp(req), 1, 0.5, 4)) return Response.json({ error: "rate limited" }, { status: 429 });
  const owner = new URL(req.url).searchParams.get("owner") || "";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner)) return Response.json({ error: "bad owner" }, { status: 400 });
  try { return Response.json(await walletHistory(owner), { headers: { "cache-control": "no-store" } }); }
  catch (e) { return e instanceof Busy ? Response.json({ error: "busy" }, { status: 503, headers: { "retry-after": "10" } }) : Response.json({ error: "node not answering" }, { status: 502 }); }
}
