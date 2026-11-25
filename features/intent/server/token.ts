/**
 * The token a plan was asked to buy by name: found by our token search (the exact ticker, "$" or not; the curated
 * one first, then the deepest pools), then held to Scout's launch read (features/intent/model/gate.ts). Runs on the
 * worker, where /api/swap is served and Scout's reads may start.
 */
import "server-only";
import { searchTokens } from "@/features/spot/server/tokens";
import { intelReport } from "@/features/scout/server/intel";
import { established, tokenGate, type GateIn } from "@/features/intent/model/gate";

export interface Found { mint: string; symbol: string; name: string; liquidityUsd: number | null; verified: boolean; createdAt: number | null }

const bare = (s: string) => s.replace(/^\$/, "").toUpperCase();
export async function findToken(ticker: string): Promise<Found | null> {
  // a ticker is often listed with its "$" ($WIF): both are asked, and the many copies of a popular name sort below
  const lists = await Promise.all([ticker, "$" + ticker].map((q) => searchTokens(q).then((r) => r.items).catch(() => [])));
  const seen = new Map<string, (typeof lists)[number][number]>();
  for (const t of lists.flat()) if (bare(t.symbol) === bare(ticker)) seen.set(t.mint, t);
  const best = [...seen.values()].sort((a, b) => Number(b.verified) - Number(a.verified) || (b.liquidity || 0) - (a.liquidity || 0))[0];
  return best ? { mint: best.mint, symbol: best.symbol, name: best.name, liquidityUsd: best.liquidity, verified: best.verified, createdAt: best.createdAt } : null;
}

/** `held`: why a plan will not buy it for `usd` (null: it may); `said`: Scout's flags shown with a plan that buys it */
export async function gateToken(t: Found, usd: number): Promise<{ held: string | null; said: string[] }> {
  const r = await intelReport(t.mint).catch(() => null);
  const flags = r?.verdict?.flags || [];
  const g: GateIn = { status: r?.status || "failed", bad: r?.verdict ? flags.filter((f) => f.level === "bad").length : null,
    insidersPct: r?.intel?.coverage === "launch" ? r.intel.insiders.nowPct : null, liquidityUsd: t.liquidityUsd, verified: t.verified, createdAt: t.createdAt };
  const held = tokenGate(t.symbol, g, usd);
  const said = !held && established(g) ? flags.filter((f) => f.level === "bad").map((f) => "Scout's launch read: " + f.text + " (an old, curated, deep token: said, not blocking).") : [];
  return { held, said };
}
