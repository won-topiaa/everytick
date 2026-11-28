import { alphaRefuse } from "@/features/points/server/alphapass";
/**
 * Limit orders on tokens (Jupiter Trigger, version 2): POST /api/swap/txo/<action>.
 *   challenge { wallet }                          → the message for the wallet to sign
 *   verify    { wallet, signature }               → the wallet's session with Jupiter
 *   refresh   { wallet, refreshToken }            → the same, renewed
 *   craft     { token, wallet, inputMint, outputMint, amount }                → the unsigned deposit
 *   create    { token, …craft, requestId, signedTx, triggerMint, triggerCondition, triggerPriceUsd, slippageBps, expiresAt }
 *   orders    { token, state: "active" | "past", mint? }                      → the wallet's orders
 *   cancel    { token, id }                       → the unsigned withdrawal
 *   confirm   { token, id, signedTx, requestId }  → the withdrawal sent
 * Everything is a POST, reads included, because the session token travels in the body and must not be cached; and
 * the path is under /api/swap/tx* because that is one of the few patterns the CDN lets a POST through on (nginx
 * sends /api/swap/ to the worker). The rules are in features/spot/model/limit.ts, the calls in features/spot/server/limit.ts.
 */
import { LimitError, cancel, challenge, confirmCancel, craft, create, orders, refresh, verify } from "@/features/spot/server/limit";
import { cleanCraft, cleanCreate, isMint, isOrderId, isSignedTx, isToken } from "@/features/spot/model/limit";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
const no = (error: string, status = 400) => Response.json({ error }, { status, headers });

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const { action } = await ctx.params;
  if (!allow("txo:" + clientIp(req), 1, 3, 24)) return no("Too many requests. Wait a moment.", 429);
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return no("bad json"); }
  try {
    if (action === "challenge") return isMint(b.wallet) ? Response.json(await challenge(b.wallet), { headers }) : no("wallet is required");
    if (action === "verify") return isMint(b.wallet) && typeof b.signature === "string" && /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(b.signature) ? Response.json(await verify(b.wallet, b.signature), { headers }) : no("wallet and signature are required");
    if (action === "refresh") return isMint(b.wallet) && isToken(b.refreshToken) ? Response.json(await refresh(b.wallet, b.refreshToken), { headers }) : no("wallet and refreshToken are required");
    if (!isToken(b.token)) return no("Sign in with your wallet again.", 401);
    if (action === "craft") { const r = cleanCraft(b); return typeof r === "string" ? no(r) : Response.json(await craft(r, b.token), { headers }); }
    if (action === "create") { const r = cleanCreate(b, Date.now()); return typeof r === "string" ? no(r) : Response.json(await create(r, b.token), { headers }); }
    if (action === "orders") return Response.json({ orders: await orders(b.token, b.state === "past" ? "past" : "active", isMint(b.mint) ? b.mint : null) }, { headers });
    if (action === "cancel") return isOrderId(b.id) ? Response.json(await cancel(b.id, b.token), { headers }) : no("id is required");
    if (action === "confirm") return isOrderId(b.id) && isSignedTx(b.signedTx) && isOrderId(b.requestId) ? Response.json(await confirmCancel(b.id, b.signedTx, b.requestId, b.token), { headers }) : no("id, signedTx and requestId are required");
    return no("not found", 404);
  } catch (e) {
    if (e instanceof LimitError) return no(e.message, e.status);
    return no("The request could not be completed.", 500);
  }
}
