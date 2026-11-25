/**
 * A solved plan turned into what is sent: the legs the atomic engine builds together (swaps and deposits, one
 * signature), and the order a ticket carries for the wallet to sign (a Phoenix perp, whose transaction Phoenix's
 * own API builds, so it cannot sit inside ours). Pure; the requests are POST /api/swap/txi/build's legs.
 */
import type { Leg, Plan } from "./solve.ts";

export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export type LegRequest =
  | { kind: "earn"; id: string; lend: { kind: "reserve" | "vault" | "jup" | "jvault" | "hylo"; id: string; action: "deposit" | "withdraw"; amount: number }; what: string }
  | { kind: "swap"; id: string; from: string; to: string; amount: string; slippageBps?: number; what: string };
export interface TicketOrder { symbol: string; side: "long" | "short"; leverage: number; marginUsd: number; stopPct: number | null; venue?: "jupiter" }

const money = (n: number) => "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });

export const SOL_MINT = "So11111111111111111111111111111111111111112";
/** what a SOL budget sells into USDC above what the deposits need, so the least the swap can deliver still covers them */
export const SOL_BUFFER = 0.01;

/**
 * `pre`: steps that must land before `atomic` is built. Paid in SOL, the deposits' USDC is bought first: each
 * deposit's builder checks the wallet holds what it puts in and simulates on its own, so USDC that only an earlier
 * leg of the same transaction would bring cannot pass it. Two signatures, said as such.
 */
export function sendable(plan: Plan, o: { pay: "USDC" | "SOL"; xsolId: string | null; spot: Record<string, string>; solUsd?: number | null }): { pre: LegRequest[]; atomic: LegRequest[]; ticket: TicketOrder | null; refused: string | null; note?: string } {
  if (o.pay === "SOL" && !(o.solUsd && o.solUsd > 0)) return { pre: [], atomic: [], ticket: null, refused: "No SOL price right now to size this. Try again in a moment." };
  const atomic: LegRequest[] = [];
  let ticket: TicketOrder | null = null;
  for (const [i, l] of plan.legs.entries()) {
    const id = "leg" + i;
    const usd = +(l as Exclude<Leg, { kind: "perp" }>).usd?.toFixed?.(2);
    if (l.kind === "swap") {
      const to = o.spot[l.to];
      if (!to) return { pre: [], atomic: [], ticket: null, refused: "There is no spot token for " + l.to + " to swap into." };
      if (o.pay === "SOL" && to === SOL_MINT) continue;   // paid in SOL: the SOL is already held
      atomic.push(o.pay === "SOL"
        ? { kind: "swap", id, from: SOL_MINT, to, amount: String(Math.floor((l.usd / o.solUsd!) * 1e9)), slippageBps: 50, what: "Buy " + l.to + " with " + money(usd) + " of SOL" }
        : { kind: "swap", id, from: USDC, to, amount: String(Math.floor(l.usd * 1e6)), slippageBps: 50, what: "Buy " + l.to + " with " + money(usd) });
    } else if (l.kind === "supply") {
      const [kind, ...rest] = l.id.split(":");
      if (!["reserve", "vault", "jup", "jvault", "hylo"].includes(kind)) return { pre: [], atomic: [], ticket: null, refused: "That place cannot be deposited to from here." };
      atomic.push({ kind: "earn", id, lend: { kind: kind as "reserve", id: rest.join(":"), action: "deposit", amount: usd }, what: "Put " + money(usd) + " in " + l.name + " (" + l.venue + ")" });
    } else if (l.kind === "xsol") {
      if (!o.xsolId) return { pre: [], atomic: [], ticket: null, refused: "xSOL is not on the list right now." };
      atomic.push({ kind: "earn", id, lend: { kind: "hylo", id: o.xsolId, action: "deposit", amount: usd }, what: "Buy xSOL with " + money(usd) });
    } else if (l.kind === "perp") {
      // Jupiter's ticket opens with collateral and leverage and carries no stop: a plan with one never goes there
      if (l.venue === "Jupiter Perps" && l.stopPct == null) ticket = { symbol: l.symbol, side: l.side, leverage: l.leverage, marginUsd: l.marginUsd, stopPct: null, venue: "jupiter" };
      else if (l.venue !== "Phoenix") return { pre: [], atomic: [], ticket: null, refused: l.venue + " is not built from a plan yet." };
      else ticket = { symbol: l.symbol, side: l.side, leverage: l.leverage, marginUsd: l.marginUsd, stopPct: l.stopPct };
    }
  }
  // paid in SOL: the deposits are paid in USDC, so the SOL they need is sold first, in the same transaction or bundle
  if (o.pay === "SOL") {
    const need = atomic.filter((a) => a.kind === "earn").reduce((s, a) => s + (a.kind === "earn" ? a.lend.amount : 0), 0);
    if (need > 0) {
      const sell = need * (1 + SOL_BUFFER) / o.solUsd!;
      const pre: LegRequest[] = [{ kind: "swap", id: "fund", from: SOL_MINT, to: USDC, amount: String(Math.floor(sell * 1e9)), slippageBps: 50, what: "Sell " + +sell.toFixed(4) + " SOL for USDC" }];
      return { pre, atomic, ticket, refused: null, note: "About " + money(need * SOL_BUFFER) + " of USDC is left over in your wallet, so a price move cannot leave a deposit short." };
    }
  }
  return { pre: [], atomic, ticket, refused: null };
}
