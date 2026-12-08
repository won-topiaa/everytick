/**
 * Liquidity pools on Solana and what providing to them has paid: fees (base) and incentive tokens (reward), as
 * DefiLlama's yields index reports them. A list to compare, not a promise: a pool's yield moves with its volume,
 * and a pair whose prices drift apart loses against holding (impermanent loss; `il`). Pure: the shaping of the
 * index's rows and the list's order.
 */
export interface LpPool {
  id: string; venue: string; pair: string; meta: string | null; tvl: number; apy: number; base: number | null; reward: number | null;
  mean30: number | null; vol1d: number | null; il: boolean; stable: boolean; tokens: string[];
}
const VENUE: Record<string, string> = { "raydium-amm": "Raydium", "orca-dex": "Orca", "kamino-liquidity": "Kamino", "meteora-dlmm": "Meteora", "meteora-dynamic-amm": "Meteora", "gmx-solana": "GMX", "lifinity-v2": "Lifinity", "omnipair": "Omnipair" };
export const LP_MIN_TVL = 100_000;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** DefiLlama's rows → Solana pools of two or more assets with at least $100k in them and a yield that is not flagged an outlier */
export function shapePools(rows: unknown): LpPool[] {
  if (!Array.isArray(rows)) return [];
  const out: LpPool[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    if (r.chain !== "Solana" || r.exposure !== "multi" || r.outlier === true || /lend/.test(String(r.project))) continue;   // a lending market is on Earn
    const tvl = num(r.tvlUsd), apy = num(r.apy);
    if (tvl == null || tvl < LP_MIN_TVL || apy == null || apy < 0 || apy > 10_000) continue;
    const project = String(r.project || "");
    out.push({ id: String(r.pool), venue: VENUE[project] || project.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()), pair: String(r.symbol || "").replace(/^WSOL\b/, "SOL").replace(/-WSOL\b/g, "-SOL"), meta: typeof r.poolMeta === "string" ? r.poolMeta : null,
      tvl, apy, base: num(r.apyBase), reward: num(r.apyReward), mean30: num(r.apyMean30d), vol1d: num(r.volumeUsd1d), il: r.ilRisk === "yes", stable: r.stablecoin === true,
      tokens: Array.isArray(r.underlyingTokens) ? (r.underlyingTokens as unknown[]).filter((t): t is string => typeof t === "string").slice(0, 4) : [] });
  }
  return out.sort((a, b) => b.tvl - a.tvl).slice(0, 400);
}

export type LpSort = "apy" | "tvl" | "vol";
export type LpFilter = "all" | "stable" | "sol" | string;
/** the list as shown: by venue or kind, ordered; a yield is compared on its 30-day mean where there is one, so one busy day does not lead */
export function viewPools(pools: LpPool[], filter: LpFilter, sort: LpSort, q = ""): LpPool[] {
  const t = q.trim().toUpperCase();
  const rows = pools.filter((p) => (filter === "all" || (filter === "stable" ? p.stable : filter === "sol" ? /(^|-)SOL(-|$)/.test(p.pair) : p.venue === filter)) && (
    !t ||
    p.pair.toUpperCase().includes(t) ||
    p.venue.toUpperCase().includes(t) ||
    (p.meta || "").toUpperCase().includes(t) ||
    p.tokens.some((m) => m.toUpperCase().includes(t))
  ));
  const key = (p: LpPool) => (sort === "tvl" ? p.tvl : sort === "vol" ? p.vol1d || 0 : p.mean30 ?? p.apy);
  return rows.sort((a, b) => key(b) - key(a));
}
