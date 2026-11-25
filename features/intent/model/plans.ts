/**
 * Plans the trader built, kept on this device per wallet, so the Plan block can show what each became and undo it.
 * Pure: the storage text in and out, the board's name, and the legs that undo a plan.
 */
import type { Intent } from "./parse.ts";
import type { Leg } from "./solve.ts";
import type { LegRequest } from "./legs.ts";

/** `xsolId`: Hylo's xSOL mint as the solver read it, kept so undo never has to know it */
export interface SavedPlan { id: string; at: number; words: string; intent: Intent; title: string; legs: Leg[]; budgetUsd: number; xsolId: string | null }
export const KEEP = 20;
export const storeKey = (wallet: string) => "et-plans:" + wallet;

export function readPlans(raw: string | null): SavedPlan[] {
  try { const v = JSON.parse(raw || "[]"); return Array.isArray(v) ? v.filter((p) => p && typeof p.id === "string" && Array.isArray(p.legs)).slice(0, KEEP) : []; } catch { return []; }
}
export function addPlan(raw: string | null, p: SavedPlan): string {
  return JSON.stringify([p, ...readPlans(raw).filter((x) => x.id !== p.id)].slice(0, KEEP));
}
export function dropPlan(raw: string | null, id: string): string {
  return JSON.stringify(readPlans(raw).filter((x) => x.id !== id));
}

/** what the board is called: "SOL 2× · no liq", "Dollars ≥ 8%", "SOL neutral · funding" */
export function boardName(i: Intent): string {
  const e = i.exposure;
  if (e.asset === "USD") return "Dollars" + (i.limits.minYieldPct ? " ≥ " + i.limits.minYieldPct + "%" : " earning");
  if (e.side === "neutral") return e.asset + " neutral · funding";
  return e.asset + " " + (e.side === "short" ? "short " : "") + e.leverage + "×" + (i.limits.noLiquidation ? " · no liq" : "");
}

/**
 * The legs that take a plan's deposits back out, built the same way as it was built: each deposit withdrawn up to
 * what was put in and what is there now (`held`, dollars by Earn id). Swaps are not reversed here (the asset bought
 * stays in the wallet), and a perp is closed from its own row: both are said, not done behind the trader's back.
 */
export function undoLegs(p: SavedPlan, held: Record<string, number>, xsolId: string | null): { legs: LegRequest[]; left: string[] } {
  const legs: LegRequest[] = [], left: string[] = [];
  for (const [i, l] of p.legs.entries()) {
    if (l.kind === "supply") {
      const [kind, ...rest] = l.id.split(":"); const id = rest.join(":");
      const amount = +Math.min(l.usd, held[id] ?? 0).toFixed(2);
      if (amount > 0) legs.push({ kind: "earn", id: "undo" + i, lend: { kind: kind as "reserve", id, action: "withdraw", amount }, what: "Take $" + amount + " out of " + l.name });
    } else if (l.kind === "xsol" && xsolId) {
      const amount = +Math.min(l.usd, held[xsolId] ?? 0).toFixed(2);
      if (amount > 0) legs.push({ kind: "earn", id: "undo" + i, lend: { kind: "hylo", id: xsolId, action: "withdraw", amount }, what: "Sell $" + amount + " of xSOL for USDC" });
    } else if (l.kind === "swap") left.push("The " + l.to + " bought stays in your wallet; sell it on Spot to be back in dollars.");
    else if (l.kind === "perp") left.push("Close the " + l.symbol + " " + l.side + " from its row in Positions.");
  }
  return { legs, left };
}
