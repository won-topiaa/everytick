import { alphaRefuse } from "@/features/points/server/alphapass";
/**
 * Orders on the venues besides our own: POST /api/swap/txv/open | close | execute.
 *
 * The path is what it is because of the CDN: writes only pass on the few path patterns that allow POST, and
 * /api/swap/tx* is one of them (and nginx sends /api/swap/ to the worker, where this belongs).
 *   open     → a quote and the unsigned transaction for the wallet to sign
 *   close    → the same for closing a position in full
 *   execute  → a transaction the trader signed that the venue's keeper has to co-sign (Jupiter's instant orders)
 */
import { cancelOrderOn, closeOn, openOn } from "@/features/perps/server/venuetrade";
import { jupExecute } from "@/features/perps/server/venuetrade/jupiter";
import type { CloseRequest, OpenRequest, TradeVenue } from "@/features/perps/model/venuetrade";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const { action } = await ctx.params;
  if (action !== "open" && action !== "close" && action !== "cancel-order" && action !== "execute") return Response.json({ error: "not found" }, { status: 404, headers });
  const bucket = action === "execute" ? "txv-exec:" : "txv-quote:";
  if (!allow(bucket + clientIp(req), 1, action === "execute" ? 4 : 6, action === "execute" ? 16 : 36)) {
    return Response.json({ error: "Too many requests. Wait a moment." }, { status: 429, headers });
  }
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return Response.json({ error: "bad json" }, { status: 400, headers }); }
  try {
    if (action === "open") {
      const orderType = b.orderType === "limit" ? "limit" : "market";
      const limitPrice = b.limitPrice != null ? Number(b.limitPrice) : undefined;
      const r: OpenRequest = {
        venue: b.venue as OpenRequest["venue"],
        market: String(b.market || ""),
        side: b.side as OpenRequest["side"],
        pay: b.pay as OpenRequest["pay"],
        amount: Number(b.amount),
        leverage: Number(b.leverage),
        slippageBps: Number(b.slippageBps ?? 50),
        wallet: String(b.wallet || ""),
        orderType,
        ...(limitPrice && limitPrice > 0 ? { limitPrice } : {}),
      };
      return Response.json(await openOn(r), { headers });
    }
    if (action === "close") {
      const r: CloseRequest = { venue: b.venue as CloseRequest["venue"], position: String(b.position || ""), wallet: String(b.wallet || ""), slippageBps: Number(b.slippageBps ?? 100), receive: b.receive === "SOL" ? "SOL" : "USDC" };
      return Response.json(await closeOn(r), { headers });
    }
    if (action === "cancel-order") {
      return Response.json(await cancelOrderOn(b.venue as TradeVenue, String(b.order || ""), String(b.wallet || "")), { headers });
    }
    if (b.venue !== "jupiter" || typeof b.tx !== "string" || b.tx.length > 2200 || typeof b.action !== "string") return Response.json({ error: "venue, action and tx are required" }, { status: 400, headers });
    return Response.json({ signature: await jupExecute(b.action, b.tx) }, { headers });
  } catch (e) { return Response.json({ error: String((e as Error).message) }, { status: 400, headers }); }
}
