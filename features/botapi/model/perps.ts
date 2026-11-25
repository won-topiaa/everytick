/**
 * The trading API's perps, as rules: what a bot may ask for and the exact request each venue's builder receives.
 *
 * Phoenix orders are built by our order service (relay/server.mjs), the same one the terminal uses, so the builder
 * fee rides in every taker order there. Jupiter Perps and GMX-Solana are built by features/perps/server/venuetrade.
 * Two things are fixed here and never taken from the caller: the wallet is the key's, and the wallet itself pays
 * and signs (no one-click session key, no other fee payer). Only the order kinds a bot needs are let through;
 * the terminal's own (session keys, maker setup, invite codes) are not.
 */
export type PerpVenue = "phoenix" | "jupiter" | "gmx";
export type Problem = { problem: string };
const SYMBOL = /^[A-Z0-9._-]{1,24}$/;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : null);
const sideOf = (v: unknown): "long" | "short" | null => (v === "long" || v === "buy" || v === "bid" ? "long" : v === "short" || v === "sell" || v === "ask" ? "short" : null);
const subOf = (v: unknown): number | Problem => {
  if (v == null) return 0;
  const n = num(v);
  return n != null && Number.isInteger(n) && n >= 0 && n <= 100 ? n : { problem: "subaccount is a whole number from 0 (cross) to 100." };
};
export const venueOf = (v: unknown): PerpVenue | null => (v === "phoenix" || v === "jupiter" || v === "gmx" ? v : null);
export const symbolOf = (v: unknown): string | null => (typeof v === "string" && SYMBOL.test(v.trim().toUpperCase()) ? v.trim().toUpperCase() : null);

/** POST /perps/order on Phoenix → the order service's request. */
export function phoenixOrder(b: Record<string, unknown>, wallet: string): Record<string, unknown> | Problem {
  const kind = b.type ?? b.kind ?? "market";
  if (kind !== "market" && kind !== "limit" && kind !== "stop") return { problem: "type is market, limit or stop." };
  const symbol = symbolOf(b.symbol);
  if (!symbol) return { problem: "symbol is the market's name, like SOL or BTC (GET /perps/markets lists them)." };
  const side = sideOf(b.side);
  if (!side) return { problem: "side is long or short." };
  const quantity = num(b.size ?? b.quantity);
  if (!(quantity != null && quantity > 0)) return { problem: "size is the amount of the asset, more than 0 (0.5 for half a SOL)." };
  const price = b.price == null ? null : num(b.price);
  if (b.price != null && !(price != null && price > 0)) return { problem: "price must be a number above 0." };
  if ((kind === "limit" || kind === "stop") && price == null) return { problem: "A " + kind + " order needs a price." };
  const tif = b.timeInForce ?? b.tif ?? "gtc";
  if (tif !== "gtc" && tif !== "post" && tif !== "ioc") return { problem: "timeInForce is gtc, post or ioc." };
  const tp = b.takeProfit == null ? 0 : num(b.takeProfit), sl = b.stopLoss == null ? 0 : num(b.stopLoss);
  if (tp == null || tp < 0 || sl == null || sl < 0) return { problem: "takeProfit and stopLoss are prices above 0." };
  const sub = subOf(b.subaccount);
  if (typeof sub !== "number") return sub;
  const slippage = b.slippageBps == null ? 100 : num(b.slippageBps);
  if (!(slippage != null && slippage >= 10 && slippage <= 500)) return { problem: "slippageBps is from 10 to 500 for a market order." };
  return {
    kind, authority: wallet, symbol, side, quantity, ...(price != null ? { price } : {}), tif, reduceOnly: b.reduceOnly === true,
    ...(tp > 0 ? { takeProfit: tp } : {}), ...(sl > 0 ? { stopLoss: sl } : {}), subaccount: sub, slippage: slippage / 10_000, speed: "standard",
  };
}

/** POST /perps/close on Phoenix: a reduce-only market order for the position's size (all of it, or `fraction`). */
export function phoenixClose(b: Record<string, unknown>, wallet: string, held: { size: number; step: number } | null): Record<string, unknown> | Problem {
  const symbol = symbolOf(b.symbol);
  if (!symbol) return { problem: "symbol is the market of the position, like SOL." };
  const sub = subOf(b.subaccount);
  if (typeof sub !== "number") return sub;
  if (!held || !held.size) return { problem: "There is no open " + symbol + " position in subaccount " + sub + "." };
  const fraction = b.fraction == null ? 1 : num(b.fraction);
  if (!(fraction != null && fraction > 0 && fraction <= 1)) return { problem: "fraction is more than 0 and at most 1 (0.5 closes half)." };
  const abs = Math.abs(held.size);
  const quantity = fraction >= 1 ? abs : Math.floor((abs * fraction) / held.step) * held.step;
  if (!(quantity > 0)) return { problem: "That part of the position is below the market's smallest size." };
  return { kind: "market", authority: wallet, symbol, side: held.size > 0 ? "short" : "long", quantity: +quantity.toPrecision(12), reduceOnly: true, subaccount: sub, slippage: 0.01, speed: "standard" };
}

/** POST /perps/cancel on Phoenix: one order by its sequence number, or every order in the market. */
export function phoenixCancel(b: Record<string, unknown>, wallet: string): Record<string, unknown> | Problem {
  const symbol = symbolOf(b.symbol);
  if (!symbol) return { problem: "symbol is the market, like SOL." };
  const sub = subOf(b.subaccount);
  if (typeof sub !== "number") return sub;
  if (b.sequence == null) return { kind: "cancel-all", authority: wallet, symbol, subaccount: sub };
  const seq = typeof b.sequence === "string" || typeof b.sequence === "number" ? String(b.sequence) : "";
  const price = num(b.price), side = sideOf(b.side);
  if (!/^\d{1,20}$/.test(seq) || !(price != null && price > 0) || !side) return { problem: "To cancel one order send its sequence, price and side, as GET /perps/positions gives them." };
  return { kind: "cancel", authority: wallet, symbol, subaccount: sub, orders: [{ orderSequenceNumber: seq, price, side }] };
}

/** POST /perps/collateral on Phoenix: USDC into or out of the cross account. */
export function phoenixCollateral(b: Record<string, unknown>, wallet: string): Record<string, unknown> | Problem {
  if (b.action !== "deposit" && b.action !== "withdraw") return { problem: "action is deposit or withdraw." };
  const amount = num(b.amount);
  if (!(amount != null && amount > 0 && amount <= 10_000_000)) return { problem: "amount is the USDC to move, more than 0." };
  return { kind: b.action, authority: wallet, amount };
}

/** POST /perps/order on Jupiter Perps or GMX → the venue builder's request. */
export function poolOpen(venue: "jupiter" | "gmx", b: Record<string, unknown>, wallet: string) {
  const market = typeof b.market === "string" && b.market.length <= 64 ? b.market : typeof b.symbol === "string" ? b.symbol : "";
  if (!market) return { problem: "market is the venue's market id from GET /perps/markets." };
  const side = sideOf(b.side);
  if (!side) return { problem: "side is long or short." };
  const pay = b.pay == null ? "USDC" : b.pay;
  if (pay !== "USDC" && pay !== "SOL") return { problem: "pay is USDC or SOL." };
  const amount = num(b.collateral ?? b.amount), leverage = num(b.leverage), slippageBps = b.slippageBps == null ? 50 : num(b.slippageBps);
  if (!(amount != null && amount > 0)) return { problem: "collateral is the amount of " + pay + " to put up, more than 0." };
  if (!(leverage != null && leverage >= 1.1 && leverage <= 250)) return { problem: "leverage is from 1.1 up to the market's maximum." };
  if (!(slippageBps != null && slippageBps >= 1 && slippageBps <= 1000)) return { problem: "slippageBps is from 1 to 1000." };
  return { venue, market, side, pay: pay as "USDC" | "SOL", amount, leverage, slippageBps, wallet };
}
export function poolClose(venue: "jupiter" | "gmx", b: Record<string, unknown>, wallet: string) {
  if (typeof b.position !== "string" || !ADDRESS.test(b.position)) return { problem: "position is the position's address from GET /perps/positions." };
  const slippageBps = b.slippageBps == null ? 100 : num(b.slippageBps);
  if (!(slippageBps != null && slippageBps >= 1 && slippageBps <= 1000)) return { problem: "slippageBps is from 1 to 1000." };
  return { venue, position: b.position, wallet, slippageBps, receive: b.receive === "SOL" ? "SOL" as const : "USDC" as const };
}

export interface PhoenixPosition { venue: "phoenix"; symbol: string; subaccount: number; side: "long" | "short"; size: number; entry: number | null; mark: number | null; pnlUsd: number | null; marginUsd: number | null }
export interface PhoenixOrder { venue: "phoenix"; symbol: string; subaccount: number; side: "long" | "short"; price: number; size: number; sequence: string }

/** A Phoenix trader state (as /api/live/account gives it) in the API's shape. */
export function phoenixBook(payload: unknown, marks: Record<string, number | null>): { open: boolean; collateralUsd: number | null; positions: PhoenixPosition[]; orders: PhoenixOrder[] } {
  const p = (payload || {}) as { open?: boolean; state?: { snapshot?: { subaccounts?: unknown[] } }; decimals?: Record<string, number> };
  const subs = (p.state?.snapshot?.subaccounts || []) as Record<string, unknown>[];
  const dec = (s: string) => Number(p.decimals?.[s] ?? 0) || 0;
  const usd = (lots: unknown) => { const n = Number(lots); return Number.isFinite(n) ? n / 1e6 : null; };
  const cross = subs.find((x) => Number(x.subaccountIndex) === 0);
  const positions: PhoenixPosition[] = [], orders: PhoenixOrder[] = [];
  for (const sub of subs) {
    const index = Number(sub.subaccountIndex) || 0;
    for (const raw of (sub.positions || []) as Record<string, unknown>[]) {
      const symbol = String(raw.symbol || ""), size = Number(raw.basePositionLots) / 10 ** dec(symbol);
      if (!symbol || !Number.isFinite(size) || size === 0) continue;
      const entry = Number(raw.entryPriceUsd), mark = marks[symbol] ?? null;
      positions.push({ venue: "phoenix", symbol, subaccount: index, side: size > 0 ? "long" : "short", size, entry: Number.isFinite(entry) && entry > 0 ? entry : null, mark,
        pnlUsd: mark != null && Number.isFinite(entry) && entry > 0 ? +((mark - entry) * size).toFixed(6) : null, marginUsd: index === 0 ? null : usd(sub.collateral) });
    }
    for (const group of (sub.orders || []) as Record<string, unknown>[]) {
      const symbol = String(group.symbol || "");
      for (const o of (group.orders || []) as Record<string, unknown>[]) {
        orders.push({ venue: "phoenix", symbol, subaccount: index, side: /^(bid|buy|long)$/i.test(String(o.side || "")) ? "long" : "short", price: Number(o.priceUsd), size: Number(o.sizeRemainingLots) / 10 ** dec(symbol), sequence: String(o.orderSequenceNumber) });
      }
    }
  }
  return { open: !!p.open, collateralUsd: cross ? usd(cross.collateral) : null, positions, orders };
}
