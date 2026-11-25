/**
 * An order someone else drafted for the trader (their agent, Scout, an intent's plan) waiting for the ticket of its
 * market. The ticket takes it when it opens on that market, or at once if it is already there ("et-plan").
 * Nothing is sent: the ticket is filled, and the trader reads it and signs. When no size is given, the ticket
 * sizes it from the margin and its own live mark; a stop given as a distance is placed from that mark.
 */
export interface PendingOrder {
  symbol: string; side: "long" | "short"; leverage: number; marginUsd: number;
  size?: number; takeProfit?: number; stopLoss?: number;
  /** the stop as a percent away from the price, when the plan set a loss limit */
  stopPct?: number | null;
  /** a pool venue's ticket (Jupiter Perps) rather than our own book's; that ticket takes margin and leverage, no stop */
  venue?: "jupiter";
}

/** our own book's tickets wait under the market's name, a venue's under "venue:symbol" */
const keyOf = (symbol: string, venue?: string) => (venue ? venue + ":" + symbol : symbol);
const waiting = new Map<string, PendingOrder>();
export function putPlan(plan: PendingOrder) {
  waiting.set(keyOf(plan.symbol, plan.venue), plan);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("et-plan", { detail: { symbol: plan.symbol, venue: plan.venue || null } }));
}
export function peekPlan(symbol: string, venue?: string): PendingOrder | null { return waiting.get(keyOf(symbol, venue)) || null; }
export function takePlan(symbol: string, venue?: string): PendingOrder | null {
  const k = keyOf(symbol, venue), p = waiting.get(k) || null;
  waiting.delete(k);
  return p;
}
