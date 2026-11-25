import { positionsOf } from "@/features/perps/server/venuetrade";
import { isAddress } from "@/features/perps/model/venuetrade";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/** A wallet's open positions on the venues we trade on besides our own. */
export async function GET(req: Request) {
  if (!allow("vpos:" + clientIp(req), 1, 1, 8)) return Response.json({ error: "rate limited" }, { status: 429 });
  const wallet = new URL(req.url).searchParams.get("wallet");
  if (!isAddress(wallet)) return Response.json({ error: "wallet required" }, { status: 400 });
  try { return Response.json({ time: Date.now(), ...(await positionsOf(wallet, new URL(req.url).searchParams.get("fresh") === "1")) }, { headers: { "cache-control": "no-store" } }); }
  catch (e) { return Response.json({ error: String((e as Error).message) }, { status: 502 }); }
}
