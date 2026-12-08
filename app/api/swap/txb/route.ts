import { buildBasketCloseTxs, buildBasketOpenTxs } from "@/features/perps/server/basket-exec";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { readObjectBody } from "@/lib/server/request-body";

export const dynamic = "force-dynamic";

const clamp = (n: number, lo: number, hi: number, fallback: number) =>
  Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;

export async function POST(req: Request) {
  if (!allow("swaptxb:" + clientIp(req), 1, 6, 20)) {
    return Response.json({ ok: false, message: "Too many requests. Try again shortly." }, { status: 429 });
  }
  try {
    const parsed = await readObjectBody<Record<string, unknown>>(req, 64 * 1024);
    if (!parsed.ok) return Response.json({ ok: false, message: "Invalid request body." }, { status: parsed.status });
    const body = parsed.value;
    const action = body?.action === "close" ? "close" : "open";
    const out =
      action === "close"
        ? await buildBasketCloseTxs({
            wallet: String(body.wallet || "").slice(0, 64),
            symbol: String(body.symbol || "").slice(0, 32),
            side: body.side === "short" ? "short" : "long",
            fraction: clamp(Number(body.fraction ?? 1), 0.01, 1, 1),
            legs: Array.isArray(body.legs) ? body.legs.slice(0, 12) : [],
            slippageBps: clamp(Number(body.slippageBps ?? 100), 5, 2500, 100),
            positionAuthority: typeof body.positionAuthority === "string" ? body.positionAuthority.slice(0, 64) : undefined,
            feePayer: typeof body.feePayer === "string" ? body.feePayer.slice(0, 64) : undefined,
          })
        : await buildBasketOpenTxs({
            wallet: String(body.wallet || "").slice(0, 64),
            symbol: String(body.symbol || "").slice(0, 32),
            side: body.side === "short" ? "short" : "long",
            sizeUsd: clamp(Number(body.sizeUsd ?? 0), 0, 10_000_000, 0),
            leverage: clamp(Number(body.leverage ?? 5), 1, 50, 5),
            margin: body.margin === "isolated" ? "isolated" : "cross",
            slippageBps: clamp(Number(body.slippageBps ?? 80), 5, 2500, 80),
            positionAuthority: typeof body.positionAuthority === "string" ? body.positionAuthority.slice(0, 64) : undefined,
            feePayer: typeof body.feePayer === "string" ? body.feePayer.slice(0, 64) : undefined,
          });
    return Response.json(out, { status: out.ok ? 200 : 400 });
  } catch {
    return Response.json({ ok: false, message: "Could not prepare basket execution." }, { status: 400 });
  }
}
