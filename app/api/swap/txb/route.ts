import { buildBasketCloseTxs, buildBasketOpenTxs } from "@/features/perps/server/basket-exec";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const action = body?.action === "close" ? "close" : "open";
    const out =
      action === "close"
        ? await buildBasketCloseTxs({
            wallet: String(body.wallet || ""),
            symbol: String(body.symbol || ""),
            side: body.side === "short" ? "short" : "long",
            fraction: Number(body.fraction ?? 1),
            legs: Array.isArray(body.legs) ? body.legs : [],
            slippageBps: Number(body.slippageBps ?? 100),
            positionAuthority: typeof body.positionAuthority === "string" ? body.positionAuthority : undefined,
            feePayer: typeof body.feePayer === "string" ? body.feePayer : undefined,
          })
        : await buildBasketOpenTxs({
            wallet: String(body.wallet || ""),
            symbol: String(body.symbol || ""),
            side: body.side === "short" ? "short" : "long",
            sizeUsd: Number(body.sizeUsd ?? 0),
            leverage: Number(body.leverage ?? 5),
            margin: body.margin === "isolated" ? "isolated" : "cross",
            slippageBps: Number(body.slippageBps ?? 80),
            positionAuthority: typeof body.positionAuthority === "string" ? body.positionAuthority : undefined,
            feePayer: typeof body.feePayer === "string" ? body.feePayer : undefined,
          });
    return Response.json(out, { status: out.ok ? 200 : 400 });
  } catch {
    return Response.json({ ok: false, message: "Could not prepare basket execution." }, { status: 400 });
  }
}
