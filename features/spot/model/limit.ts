/**
 * A limit order on a token: buy or sell when its USD price reaches a level the trader names.
 *
 * It is Jupiter's Trigger API, version 2 (developers.jup.ag/docs/trigger; version 1 is no longer maintained).
 * What that means for the trader, and is said on the ticket:
 *  - The amount to be sold leaves the wallet now and waits in a vault Jupiter keeps for that wallet (a custodial
 *    account, run with Privy). It comes back when the order is cancelled; what the order buys is sent to the wallet
 *    when it fills. We never hold it and never can move it.
 *  - The wallet signs three things: a message that tells Jupiter whose orders these are (no transaction, valid a
 *    while), the deposit that places an order, and the withdrawal that cancels one.
 *  - The level is a USD price of the token. When it is reached Jupiter's keeper swaps at the market, within the
 *    slippage set on the order; it is not a resting order on a book.
 *  - The least an order can be is 10 USD.
 *
 * This file is the rules, with no network and no React: what an order means in Jupiter's fields, what may be
 * placed, what the server lets through, and how an order reads on screen.
 */
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export type LimitQuoteAsset = "SOL" | "USDC";
/** Jupiter Trigger v2 resting vault floor ($5); marketable orders at current price execute directly in 1 TX with no floor. */
export const MIN_USD = 5;
/** SOL kept back for the deposit's own fee and the accounts it opens */
export const SOL_RESERVE = 0.006;
export const EXPIRIES = [
  { key: "1d", label: "1 day", ms: 86_400_000 },
  { key: "7d", label: "7 days", ms: 7 * 86_400_000 },
  { key: "30d", label: "30 days", ms: 30 * 86_400_000 },
] as const;
export type ExpiryKey = (typeof EXPIRIES)[number]["key"];
export const SLIPPAGES_BPS = [50, 100, 300, 500, 1000] as const;
export const DEFAULT_SLIPPAGE_BPS = 100;

export type LimitSide = "buy" | "sell";
export type Condition = "above" | "below";
/** what the order is to the trader: a buy under the market, a buy over it, a sale over it, a sale under it */
export type LimitKind = "buy_below" | "buy_above" | "take_profit" | "stop_loss";
export interface Intent { inputMint: string; outputMint: string; triggerMint: string; triggerCondition: Condition; kind: LimitKind }

/**
 * The order in Jupiter's fields. The token's own price is what is watched, whichever way the order trades. A level
 * on the far side of the market is the other kind of order (a buy above the market waits for a rise, a sale below
 * it is a stop), and the ticket says which before anything is signed.
 */
/** a level within a twentieth of a percent of the price now is the price now (the field opens there, rounded) */
export const atMarket = (priceUsd: number, marketUsd: number) => marketUsd > 0 && Math.abs(priceUsd - marketUsd) / marketUsd < 0.0005;

export function limitIntent(side: LimitSide, tokenMint: string, payMint: string, priceUsd: number, marketUsd: number): Intent {
  if (side === "buy") {
    const below = priceUsd <= marketUsd || atMarket(priceUsd, marketUsd);
    return { inputMint: payMint, outputMint: tokenMint, triggerMint: tokenMint, triggerCondition: below ? "below" : "above", kind: below ? "buy_below" : "buy_above" };
  }
  const above = priceUsd >= marketUsd || atMarket(priceUsd, marketUsd);
  return { inputMint: tokenMint, outputMint: payMint, triggerMint: tokenMint, triggerCondition: above ? "above" : "below", kind: above ? "take_profit" : "stop_loss" };
}

/** one line that says what will happen, in the trader's words */
export function intentWords(kind: LimitKind, symbol: string, price: string, now = false): string {
  if (now) return `${kind === "buy_below" || kind === "buy_above" ? "Buys" : "Sells"} ${symbol} at ${price}. That is the price now: it would fill right away. Move the level to wait for a better price.`;
  switch (kind) {
    case "buy_below": return `Buys ${symbol} when it falls to ${price}.`;
    case "buy_above": return `Buys ${symbol} when it rises to ${price}. That is above the price now: it waits for a rise.`;
    case "take_profit": return `Sells ${symbol} when it rises to ${price}.`;
    case "stop_loss": return `Sells ${symbol} when it falls to ${price}. That is below the price now: it is a stop.`;
  }
}

/** Why this order cannot be placed, or null. `inputUsd`: what is being sold, in dollars, as well as we know it. */
export function limitProblem(o: {
  side: LimitSide;
  amount: number;
  priceUsd: number;
  marketUsd: number | null;
  inputUsd: number | null;
  solBalance: number | null;
  tokenBalance: number | null;
  quoteAsset?: LimitQuoteAsset;
  usdcBalance?: number | null;
}): string | null {
  const quote = o.quoteAsset ?? "SOL";
  if (!(o.priceUsd > 0) || !Number.isFinite(o.priceUsd)) return "Set the price to trade at.";
  if (!(o.amount > 0)) return o.side === "buy" ? `Set how much ${quote} to spend.` : "Nothing to sell.";
  if (!o.marketUsd || !(o.marketUsd > 0)) return "Waiting for the price now.";
  const fillsImmediately = atMarket(o.priceUsd, o.marketUsd);
  if (!fillsImmediately && o.inputUsd != null && o.inputUsd + 1e-6 < MIN_USD) {
    return `The least a resting limit order can be is $${MIN_USD} (or set Now to fill immediately).`;
  }
  if (o.side === "buy") {
    if (quote === "USDC") {
      if (o.usdcBalance != null && o.amount > o.usdcBalance + 1e-6) return "Not enough USDC in your wallet.";
    } else if (o.solBalance != null && o.amount > o.solBalance - (fillsImmediately ? 0.002 : SOL_RESERVE)) {
      return "Not enough SOL (a little is kept for the fee).";
    }
  }
  if (o.side === "sell" && o.tokenBalance != null && o.amount > o.tokenBalance) return "More than the wallet holds.";
  if (o.solBalance != null && o.solBalance < (fillsImmediately ? 0.002 : 0.003)) return "The wallet needs a little SOL for the fee.";
  return null;
}

/** About what the order gives when it fills at its level: tokens for a buy, SOL or USDC for a sale. */
export function receiveAtLevel(side: LimitSide, amount: number, priceUsd: number, solUsd: number | null, quoteAsset: LimitQuoteAsset = "SOL"): number | null {
  if (!(priceUsd > 0) || !(amount > 0)) return null;
  if (quoteAsset === "USDC") {
    return side === "buy" ? amount / priceUsd : amount * priceUsd;
  }
  if (!solUsd || !(solUsd > 0)) return null;
  return side === "buy" ? (amount * solUsd) / priceUsd : (amount * priceUsd) / solUsd;
}

/** A price as it is typed into a field: plain digits, six significant ones, never an exponent. */
export function plainPrice(n: number | null | undefined): string {
  if (n == null || !(n > 0) || !Number.isFinite(n)) return "";
  if (n >= 1) return String(Number(n.toFixed(n >= 100 ? 2 : 4)));
  const decimals = Math.min(18, Math.ceil(-Math.log10(n)) + 5);
  return n.toFixed(decimals).replace(/0+$/, "").replace(/\.$/, "");
}
/** the level a preset names: so many percent from the price now */
export const levelAt = (marketUsd: number, pct: number) => marketUsd * (1 + pct / 100);
export const PRESETS_BUY = [-1, -5, -10, -25] as const, PRESETS_SELL = [5, 10, 25, 50] as const;

// ---- what the server lets through --------------------------------------------------------------------------
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, AMOUNT = /^[1-9][0-9]{0,24}$/, ID = /^[0-9a-fA-F-]{8,64}$/;
export const isMint = (s: unknown): s is string => typeof s === "string" && MINT.test(s);
export const isRawAmount = (s: unknown): s is string => typeof s === "string" && AMOUNT.test(s);
export const isOrderId = (s: unknown): s is string => typeof s === "string" && ID.test(s);
/** a base64 transaction of a plausible size (a Solana transaction is at most 1232 bytes; version 1 allows 4096) */
export const isSignedTx = (s: unknown): s is string => typeof s === "string" && s.length >= 100 && s.length <= 6000 && /^[A-Za-z0-9+/]+=*$/.test(s);
/** Jupiter's session token as the wallet got it: passed on, never kept */
export const isToken = (s: unknown): s is string => typeof s === "string" && s.length >= 20 && s.length <= 2000 && /^[A-Za-z0-9._~+/=-]+$/.test(s);

export interface CraftRequest { wallet: string; inputMint: string; outputMint: string; amount: string }
export function cleanCraft(b: Record<string, unknown>): CraftRequest | string {
  if (!isMint(b.wallet)) return "wallet is required";
  if (!isMint(b.inputMint) || !isMint(b.outputMint) || b.inputMint === b.outputMint) return "two different tokens are required";
  if (!isRawAmount(b.amount)) return "amount is required, in the token's smallest unit";
  return { wallet: b.wallet, inputMint: b.inputMint, outputMint: b.outputMint, amount: b.amount };
}

export interface CreateRequest extends CraftRequest { requestId: string; signedTx: string; triggerMint: string; triggerCondition: Condition; triggerPriceUsd: number; slippageBps: number; expiresAt: number }
export function cleanCreate(b: Record<string, unknown>, now: number): CreateRequest | string {
  const craft = cleanCraft(b); if (typeof craft === "string") return craft;
  if (!isOrderId(b.requestId)) return "requestId is required";
  if (!isSignedTx(b.signedTx)) return "the signed deposit is required";
  if (b.triggerMint !== craft.inputMint && b.triggerMint !== craft.outputMint) return "the price watched must be one of the two tokens";
  if (b.triggerCondition !== "above" && b.triggerCondition !== "below") return "above or below is required";
  const price = Number(b.triggerPriceUsd); if (!(price > 0) || !Number.isFinite(price)) return "a price is required";
  const slip = Number(b.slippageBps); if (!Number.isInteger(slip) || slip < 1 || slip > 5000) return "slippage must be between 0.01% and 50%";
  const exp = Number(b.expiresAt); if (!Number.isFinite(exp) || exp < now + 10 * 60_000 || exp > now + 91 * 86_400_000) return "the order must expire between ten minutes and ninety days from now";
  return { ...craft, requestId: String(b.requestId), signedTx: String(b.signedTx), triggerMint: String(b.triggerMint), triggerCondition: b.triggerCondition, triggerPriceUsd: price, slippageBps: slip, expiresAt: Math.round(exp) };
}

// ---- an order as Jupiter lists it ---------------------------------------------------------------------------
export interface LimitOrder {
  id: string; state: string; inputMint: string; outputMint: string; triggerMint: string; condition: Condition; priceUsd: number;
  /** what was put in, and what of it is still waiting, in the input token's smallest unit */
  input: string; remaining: string; slippageBps: number | null; expiresAt: number | null; createdAt: number | null;
  /** for a filled order: what it gave, in the output token's smallest unit */
  output: string | null;
}
const num = (v: unknown) => { const n = typeof v === "string" && v.trim() !== "" ? Number(v) : typeof v === "number" ? v : NaN; return Number.isFinite(n) ? n : null; };
const when = (v: unknown) => { const n = num(v); if (n != null) return n < 1e11 ? n * 1000 : n; const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };
/** One order out of Jupiter's history answer; null for a row that does not read as a single price order. */
export function orderFrom(raw: unknown): LimitOrder | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r.id !== "string" || !isMint(r.inputMint) || !isMint(r.outputMint)) return null;
  if (r.orderType != null && r.orderType !== "single") return null;
  const price = num(r.triggerPriceUsd); if (price == null || !(price > 0)) return null;
  const cond = r.triggerCondition === "below" ? "below" : r.triggerCondition === "above" ? "above" : null; if (!cond) return null;
  const amount = (v: unknown) => (typeof v === "string" && /^[0-9]+$/.test(v) ? v : typeof v === "number" && v >= 0 ? String(Math.round(v)) : "0");
  return {
    id: r.id, state: typeof r.orderState === "string" ? r.orderState : "pending", inputMint: r.inputMint, outputMint: r.outputMint, triggerMint: isMint(r.triggerMint) ? r.triggerMint : r.inputMint,
    condition: cond, priceUsd: price, input: amount(r.initialInputAmount), remaining: amount(r.remainingInputAmount ?? r.initialInputAmount), slippageBps: num(r.slippageBps), expiresAt: when(r.expiresAt), createdAt: when(r.createdAt),
    output: r.outputAmount != null ? amount(r.outputAmount) : null,
  };
}
/** what the order is to the trader, from its fields: the token is the one that is not SOL (or the watched one) */
export function kindOf(o: Pick<LimitOrder, "inputMint" | "outputMint" | "triggerMint" | "condition">): LimitKind {
  const selling = o.triggerMint === o.inputMint;
  return selling ? (o.condition === "above" ? "take_profit" : "stop_loss") : (o.condition === "below" ? "buy_below" : "buy_above");
}
/** Jupiter's state, as a word on the list; `cancellable`: the wallet can take the funds back now */
export function stateWords(state: string): { word: string; cancellable: boolean; live: boolean } {
  switch (state) {
    case "pending": return { word: "Placing", cancellable: false, live: true };
    case "open": return { word: "Waiting", cancellable: true, live: true };
    case "executing": return { word: "Filling", cancellable: false, live: true };
    case "pending_withdraw": return { word: "Cancel to finish", cancellable: true, live: true };
    case "expired": return { word: "Expired, funds waiting", cancellable: true, live: true };
    case "filled": return { word: "Filled", cancellable: false, live: false };
    case "cancelled": return { word: "Cancelled", cancellable: false, live: false };
    case "failed": return { word: "Failed", cancellable: false, live: false };
    default: return { word: state, cancellable: false, live: false };
  }
}

/**
 * Whether an order belongs on the trader's list of open orders. Jupiter writes an order down the moment its
 * deposit is prepared, before anything is signed; one that was never signed stays "pending" there for good. So a
 * pending order is listed only while it can still be on its way (three minutes), and not after.
 */
export function listed(o: Pick<LimitOrder, "state" | "createdAt">, now: number): boolean {
  if (!stateWords(o.state).live) return false;
  return o.state !== "pending" || o.createdAt == null || now - o.createdAt < 3 * 60_000;
}

// ---- the wallet's session with Jupiter ----------------------------------------------------------------------
export interface JupSession { wallet: string; accessToken: string; refreshToken: string; expiresAt: number }
/** "use": the token is good. "refresh": it has run out or is about to, and can be renewed without the wallet. "sign": the wallet has to sign in again. */
export function sessionState(s: JupSession | null, wallet: string, now: number): "use" | "refresh" | "sign" {
  if (!s || s.wallet !== wallet || !s.accessToken) return "sign";
  if (s.expiresAt - now > 60_000) return "use";
  return s.refreshToken ? "refresh" : "sign";
}
export function sessionFrom(wallet: string, raw: unknown, now: number): JupSession | null {
  const r = raw as Record<string, unknown> | null;
  const access = r && (typeof r.accessToken === "string" ? r.accessToken : typeof r.token === "string" ? r.token : "");
  if (!r || !access || !isToken(access)) return null;
  const exp = typeof r.expiresAt === "string" ? Date.parse(r.expiresAt) : NaN;
  return { wallet, accessToken: access, refreshToken: typeof r.refreshToken === "string" ? r.refreshToken : "", expiresAt: Number.isFinite(exp) ? exp : now + 14 * 60_000 };
}
