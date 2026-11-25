/**
 * Limit orders on tokens, through Jupiter's Trigger API version 2 (the rules and what it means for the trader:
 * features/spot/model/limit.ts). This file is the calls. Our server stands between the page and Jupiter only to
 * add our API key and to keep the page's requests inside what Jupiter allows us; the wallet's session token is
 * passed on with each call and kept nowhere here, and nothing here can move funds: every deposit and withdrawal
 * is a transaction the wallet signs.
 */
import { JUP_HOST, jupHeaders, jupSaw429, jupTake } from "@/features/spot/server/jupbudget";
import { orderFrom, sessionFrom, type CraftRequest, type CreateRequest, type JupSession, type LimitOrder } from "@/features/spot/model/limit";

const BASE = JUP_HOST + "/trigger/v2";
/** an error whose words are fit to show: Jupiter's own reason, or ours */
export class LimitError extends Error { constructor(message: string, public status = 400) { super(message); } }

/** `silence`: what to say when Jupiter does not answer in time. For most calls nothing has happened then; for the two that send a signed transaction it may have. */
async function jup<T>(method: "GET" | "POST", path: string, body: unknown, token: string | null, timeoutMs = 12_000, silence = "Jupiter did not answer. Nothing was changed; try again."): Promise<T> {
  if (!jupTake("trade")) throw new LimitError("Jupiter is busy. Try again in a few seconds.", 429);
  let res: Response;
  try {
    res = await fetch(BASE + path, { method, headers: { "content-type": "application/json", ...jupHeaders(BASE), ...(token ? { authorization: "Bearer " + token } : {}) }, body: body == null ? undefined : JSON.stringify(body), cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
  } catch { throw new LimitError(silence, 504); }
  if (res.status === 429) { jupSaw429(); throw new LimitError("Jupiter is busy. Try again in a few seconds.", 429); }
  const j = (await res.json().catch(() => null)) as (T & { error?: unknown; details?: unknown }) | null;
  if (res.status === 401) throw new LimitError("Sign in with your wallet again.", 401);
  if (!res.ok || !j) throw new LimitError(typeof j?.error === "string" ? j.error.slice(0, 240) : "Jupiter refused the request (" + res.status + ").", res.status === 404 ? 404 : 400);
  return j;
}

export async function challenge(wallet: string): Promise<{ challenge: string }> {
  const j = await jup<{ challenge?: string }>("POST", "/auth/challenge", { walletPubkey: wallet, type: "message" }, null);
  if (typeof j.challenge !== "string" || !j.challenge.includes(wallet)) throw new LimitError("Jupiter's sign-in message did not name this wallet.");
  return { challenge: j.challenge };
}
export async function verify(wallet: string, signature: string): Promise<JupSession> {
  const s = sessionFrom(wallet, await jup<unknown>("POST", "/auth/verify", { type: "message", walletPubkey: wallet, signature, authMode: "access_refresh" }, null), Date.now());
  if (!s) throw new LimitError("Jupiter did not accept the signature.", 401);
  return s;
}
export async function refresh(wallet: string, refreshToken: string): Promise<JupSession> {
  const s = sessionFrom(wallet, await jup<unknown>("POST", "/auth/refresh", { refreshToken }, null), Date.now());
  if (!s) throw new LimitError("Sign in with your wallet again.", 401);
  return s;
}

/** The wallet's vault at Jupiter: found, or made on its first order. */
async function vaultOf(token: string): Promise<string> {
  let v: { vaultPubkey?: string };
  try { v = await jup("GET", "/vault", null, token); }
  catch (e) { if (!(e instanceof LimitError) || e.status !== 404) throw e; v = await jup("GET", "/vault/register", null, token); }
  if (typeof v.vaultPubkey !== "string") throw new LimitError("Jupiter did not give a vault for this wallet.");
  return v.vaultPubkey;
}

/** The unsigned deposit that places an order, and where it goes. */
export async function craft(r: CraftRequest, token: string): Promise<{ transaction: string; requestId: string; vault: string }> {
  const vault = await vaultOf(token);
  const j = await jup<{ transaction?: string; requestId?: string; receiverAddress?: string; amount?: string; mint?: string }>("POST", "/deposit/craft", { inputMint: r.inputMint, outputMint: r.outputMint, userAddress: r.wallet, amount: r.amount, orderType: "price", orderSubType: "single" }, token);
  // what comes back is what the wallet will be asked to sign: it must be this order's deposit, into this wallet's vault
  if (typeof j.transaction !== "string" || typeof j.requestId !== "string") throw new LimitError("Jupiter did not return a deposit to sign.");
  if (j.receiverAddress !== vault || j.amount !== r.amount || j.mint !== r.inputMint) throw new LimitError("Jupiter's deposit does not match the order. Nothing was signed.");
  return { transaction: j.transaction, requestId: j.requestId, vault };
}

export async function create(r: CreateRequest, token: string): Promise<{ id: string; signature: string | null; confirmed: boolean }> {
  const j = await jup<{ id?: string; txSignature?: string; depositConfirmed?: boolean }>("POST", "/orders/price", {
    orderType: "single", depositRequestId: r.requestId, depositSignedTx: r.signedTx, userPubkey: r.wallet, inputMint: r.inputMint, inputAmount: r.amount, outputMint: r.outputMint,
    triggerMint: r.triggerMint, triggerCondition: r.triggerCondition, triggerPriceUsd: r.triggerPriceUsd, slippageBps: r.slippageBps, expiresAt: r.expiresAt,
  }, token, 50_000, "Jupiter has not confirmed the order yet. It may still be placed: look at your limit orders before placing it again.");
  if (typeof j.id !== "string") throw new LimitError("Jupiter did not confirm the order. Check your orders before trying again.");
  return { id: j.id, signature: typeof j.txSignature === "string" ? j.txSignature : null, confirmed: j.depositConfirmed !== false };
}

export async function orders(token: string, state: "active" | "past", mint: string | null): Promise<LimitOrder[]> {
  const j = await jup<{ orders?: unknown[] }>("GET", "/orders/history?state=" + state + "&limit=50" + (mint ? "&mint=" + mint : ""), null, token);
  return (Array.isArray(j.orders) ? j.orders : []).map(orderFrom).filter((o): o is LimitOrder => !!o);
}

/** Step one of a cancel: the order stops, and the withdrawal to sign comes back. */
export async function cancel(id: string, token: string): Promise<{ transaction: string; requestId: string }> {
  const j = await jup<{ transaction?: string; requestId?: string }>("POST", "/orders/price/cancel/" + id, null, token);
  if (typeof j.transaction !== "string" || typeof j.requestId !== "string") throw new LimitError("Jupiter did not return a withdrawal to sign.");
  return { transaction: j.transaction, requestId: j.requestId };
}
export async function confirmCancel(id: string, signedTx: string, requestId: string, token: string): Promise<{ signature: string | null }> {
  const j = await jup<{ txSignature?: string }>("POST", "/orders/price/confirm-cancel/" + id, { signedTransaction: signedTx, cancelRequestId: requestId }, token, 50_000, "Jupiter has not confirmed the withdrawal yet. Look at your limit orders; if the order is still there, press Cancel again.");
  return { signature: typeof j.txSignature === "string" ? j.txSignature : null };
}
