/**
 * Whether a token found by name may be bought from a plan: Scout's read of its launch must be in, show no flag it
 * calls bad, and the wallets that bought it at launch together must hold under a fifth of it now. A token the gate
 * stops can still be bought from its own page, where the trader sees why; a plan does not walk anyone into it.
 * Spec: claude/intent-engine-atomic-execution-spec-2026-11-17.md (token-spot recipe).
 */
export const INSIDERS_MAX = 20;
/** the pool may move this much against the buy before a plan refuses it */
export const IMPACT_MAX = 0.03;

export interface GateIn {
  status: "ready" | "queued" | "working" | "failed"; bad: number | null; insidersPct: number | null; liquidityUsd: number | null;
  /** verified by Jupiter's curated list, $1M+ in its pools and 90+ days old (`established`) */
  verified?: boolean; createdAt?: number | null;
}
export const ESTABLISHED = { liquidityUsd: 1_000_000, days: 90 };
/**
 * A token old, deep and curated enough that its launch no longer decides who holds it: Scout's launch flags (a
 * serial deployer, a bundled first block) describe a past that its market has long since diluted, so they are
 * said with the plan rather than stopping it. Insiders still holding a fifth stop it either way.
 */
export function established(g: GateIn, now = Date.now()): boolean {
  return !!g.verified && (g.liquidityUsd || 0) >= ESTABLISHED.liquidityUsd && !!g.createdAt && now - g.createdAt >= ESTABLISHED.days * 86_400_000;
}

/** null when it passes; otherwise the reason, said to the trader */
export function tokenGate(symbol: string, g: GateIn, usd: number): string | null {
  if (g.status === "queued" || g.status === "working") return "The launch index is still reading " + symbol + "'s launch. Ask again in a minute.";
  if (g.status !== "ready" || g.bad == null) return "The launch index could not verify " + symbol + "'s launch, so a plan will not buy it. Its page shows what is known.";
  if (g.bad > 0 && !established(g)) return "The launch checks flagged " + symbol + " (" + g.bad + " bad sign" + (g.bad > 1 ? "s" : "") + "), so a plan will not buy it. Its page says why.";
  if (g.insidersPct != null && g.insidersPct >= INSIDERS_MAX) return "Launch insiders still hold " + Math.round(g.insidersPct) + "% of " + symbol + ", so a plan will not buy it.";
  const impact = spotImpact(usd, g.liquidityUsd);
  if (impact == null) return "No pool depth is known for " + symbol + ", so the buy cannot be priced.";
  if (impact > IMPACT_MAX) return "$" + Math.round(usd).toLocaleString("en-US") + " would move " + symbol + "'s pools about " + (impact * 100).toFixed(1) + "%; try a smaller amount.";
  return null;
}

/**
 * What a buy of `usd` moves a constant-product pool holding `liquidityUsd` across both sides: the dollar side holds
 * half, and paying in d against a reserve R moves the price by about d / R (x·y = k, small d). Several pools only
 * share the load, so this is an upper bound.
 */
export function spotImpact(usd: number, liquidityUsd: number | null): number | null {
  if (!liquidityUsd || liquidityUsd <= 0) return null;
  return usd / (liquidityUsd / 2);
}
