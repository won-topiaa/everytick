import { prepareOrder } from "@/features/telegram/server/prepare";
import { orderReceipt } from "@/features/telegram/model/receipt";
import { alphaRefuse } from "@/features/points/server/alphapass";
import { readCookie } from "@/lib/cookies";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { intent, rememberMessage } from "@/features/telegram/server/db";
import { body, fail, ok } from "@/features/botapi/server/gate";
export const dynamic = "force-dynamic";
/** GET → a prepared order from the bot, for its sign page. The id is 12 random bytes; it says what, not who signs. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!allow("tg-intent-get:" + clientIp(req), 1, 4, 16)) return fail("rate_limited", "Try again shortly.", 429);
  const id = (await ctx.params).id;
  if (!/^[A-Za-z0-9_-]{12,24}$/.test(id)) return fail("bad_request", "Open the button from the bot again.", 400);
  const i = intent(id);
  if (!i) return fail("not_found", "This order is not here. Ask the bot again.", 404);
  return ok({ id: i.id, wallet: i.wallet, plan: i.plan, verifiedOrder: !!i.receipt_digest, signature: i.signature && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(i.signature) ? i.signature : null, status: i.status, expires: i.expires, open: i.status === "open" && i.expires > Date.now() });
}

/** Prepare only the stored plan. The browser can choose execution preferences, not order terms. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  if (!allow("tg-prepare:" + clientIp(req), 1, 0.5, 6)) return fail("rate_limited", "Try again shortly.", 429);
  const { id } = await ctx.params;
  const order = intent(id);
  if (!order || order.status !== "open" || order.expires < Date.now()) return fail("not_found", "This order has ended.", 409);
  const prefs = await body<{ priority?: unknown; slippageBps?: unknown }>(req, 1024);
  if (!prefs) return fail("bad_request", "Invalid order preferences.", 400);
  const priority = prefs.priority === "turbo" || prefs.priority === "normal" ? prefs.priority : "fast";
  const slip = typeof prefs.slippageBps === "number" && Number.isFinite(prefs.slippageBps) && prefs.slippageBps > 0
    ? Math.max(10, Math.min(5000, Math.round(prefs.slippageBps))) : "auto";
  try {
    const tx = await prepareOrder(order, priority, slip, readCookie(req, "et_ref"));
    const receipt = orderReceipt(tx, order.wallet, false);
    if (!receipt || !rememberMessage(id, receipt.digest)) return fail("rejected", "Please refresh the order and try again.", 409);
    return ok({ tx });
  } catch { return fail("upstream", "Could not prepare the order. Check the balance and try again.", 503); }
}
