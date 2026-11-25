import { decodeTrader, getPhoenixTraderSubaccountAddress } from "@ellipsis-labs/rise";
import { getMultiple } from "@/lib/server/rpc";
import { allow, clientIp } from "@/lib/server/ratelimit";

export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const owner = new URL(req.url).searchParams.get("authority") || "";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner)) return Response.json({}, { status: 400 });
  if (!allow("one-click:" + clientIp(req), 1, 4, 16)) return Response.json({}, { status: 429 });
  try {
    const address = await getPhoenixTraderSubaccountAddress({ authority: owner as never, traderPdaIndex: 0, subaccountIndex: 0 });
    const { data } = await getMultiple([String(address)]);
    const signer = data[0] ? String(decodeTrader(new Uint8Array(data[0])).positionAuthority) : null;
    return Response.json({ signer }, { headers: { "cache-control": "no-store" } });
  } catch { return Response.json({}, { status: 503 }); }
}
