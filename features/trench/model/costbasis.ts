/**
 * Average cost (owner, 4 Dec 2026: "show my average price"). Nothing on our side knows what a wallet paid, so the
 * buys and sells made on Everytick in this browser are kept per wallet and token (costbook.ts), by the average-cost
 * method: a buy adds its tokens and its dollars; a sell takes tokens away at the average, which it leaves as it was.
 * What the screen shows is measured against the holding read from the chain, so tokens bought elsewhere are
 * reported as not covered rather than averaged in.
 * Shared by server and browser; nothing here reaches the network.
 */

/** tokens held by this book, and the dollars they cost */
export interface Lot { qty: number; cost: number }

const ok = (n: number) => Number.isFinite(n) && n > 0;

export function bought(l: Lot | null | undefined, qty: number, usd: number): Lot {
  const base = l && ok(l.qty) && ok(l.cost) ? l : { qty: 0, cost: 0 };
  return ok(qty) && ok(usd) ? { qty: base.qty + qty, cost: base.cost + usd } : base;
}

export function sold(l: Lot | null | undefined, qty: number): Lot | null {
  if (!l || !ok(l.qty) || !ok(qty)) return l ?? null;
  const left = l.qty - qty;
  if (left <= l.qty * 1e-6) return null;
  return { qty: left, cost: l.cost * (left / l.qty) };
}

export const avgOf = (l: Lot | null | undefined): number | null => (l && ok(l.qty) && ok(l.cost) ? l.cost / l.qty : null);

export interface Position {
  avg: number | null;
  /** share of the chain's holding the book covers (1: all of it) */
  covered: number | null;
  pnlUsd: number | null;
  pnlPct: number | null;
}

/** the average and the profit for what the wallet holds now */
export function position(l: Lot | null | undefined, held: number, price: number | null): Position {
  const avg = avgOf(l);
  if (avg == null || !ok(held)) return { avg: null, covered: null, pnlUsd: null, pnlPct: null };
  const counted = Math.min(held, l!.qty);
  const covered = counted / held;
  const has = price != null && ok(price);
  return { avg, covered, pnlUsd: has ? (price! - avg) * counted : null, pnlPct: has ? (price! / avg - 1) * 100 : null };
}

/** the book a wallet had before it was kept: its armed TP/SL rules' entries (a price and an amount per buy) */
export function lotFromRules(rules: { mint: string; entryPrice: number; entryAmount: number; status: string }[], mint: string): Lot | null {
  let lot: Lot | null = null;
  for (const r of rules) {
    if (r.mint !== mint || r.status === "cancelled" || !ok(r.entryPrice) || !ok(r.entryAmount)) continue;
    lot = bought(lot, r.entryAmount, r.entryAmount * r.entryPrice);
  }
  return lot;
}

/** a token amount as a trader reads it: 0.0001240, 0.3315, 12.5, 1.2K (never rounded to 0) */
export function formatQty(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e4) return (n / 1e3).toFixed(1) + "K";
  if (n >= 1) return Number(n.toFixed(4)).toLocaleString("en-US", { maximumFractionDigits: 4 });
  return Number(n.toPrecision(4)).toString().replace(/e-(\d)$/, "e-0$1");
}
