import { alphaRefuse } from "@/features/points/server/alphapass";
/**
 * Two legs in one transaction: POST /api/swap/txc/build { wallet, reserve, sol, pay? } → the unsigned transaction that
 * buys the reserve's token with SOL (or USDC, pay: "USDC"; `sol` is then the USDC amount) and supplies it (features/earn/server/combo.ts). Under /api/swap/tx* because that is
 * one of the few patterns the CDN lets a POST through on.
 */
import { buildBuyAndSupply, buildLeverage } from "@/features/earn/server/combo";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const { action } = await ctx.params;
  if (action !== "build" && action !== "leverage") return Response.json({ error: "not found" }, { status: 404, headers });
  if (!allow("txc:" + clientIp(req), 1, 1, 8)) return Response.json({ error: "Too many requests. Wait a moment." }, { status: 429, headers });
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return Response.json({ error: "bad json" }, { status: 400, headers }); }
  try {
    return Response.json(action === "leverage"
      // POST /api/swap/txc/leverage { wallet, reserve, usdc }: borrow USDC, buy the reserve's token, supply it — one transaction
      ? await buildLeverage({ wallet: String(b.wallet || ""), reserve: String(b.reserve || ""), usdc: Number(b.usdc), slippageBps: b.slippageBps == null ? undefined : Number(b.slippageBps) })
      : await buildBuyAndSupply({ wallet: String(b.wallet || ""), reserve: String(b.reserve || ""), sol: Number(b.sol), pay: b.pay === "USDC" ? "USDC" : "SOL", slippageBps: b.slippageBps == null ? undefined : Number(b.slippageBps) }), { headers });
  }
  catch (e) { return Response.json({ error: String((e as Error).message).slice(0, 260) }, { status: 400, headers }); }
}
