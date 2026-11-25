/**
 * Where liquidity can be provided for a token and what providing it has been paying: Meteora's DLMM pools for the
 * token, from Meteora's own data service (dlmm.datapi.meteora.ag/pools?query=<mint>; no key).
 *
 * What a pool "pays" is the trading fees its providers collected over the last day as a part of what the pool
 * holds — worked out here from the two figures, not taken from the service's own rate fields (its `apr` is this
 * same daily figure in percent, its `apy` a compounding of it that no provider actually earns). Fees are not
 * profit: a provider ends up holding more of whichever token fell.
 */
export interface LpPool {
  id: string;
  /** the pair as the pool names it, e.g. "JUP-SOL" */
  name: string;
  /** the token on the other side */
  against: string;
  /** the pool's two tokens in its own order: the first ("X") is the one priced, in units of the second ("Y") */
  mintX: string; mintY: string; symbolX: string; symbolY: string;
  /** price steps of this many hundredths of a percent; the pool's own fee, in percent */
  binStep: number; feePct: number;
  tvlUsd: number; volume24hUsd: number; fees24hUsd: number;
  /** fees of the last day as a part of what the pool holds (0.003 = 0.3%) */
  dayYield: number;
  /** both tokens are verified by the service */
  verified: boolean;
}
export interface LpBook { mint: string; pools: LpPool[]; /** pools the service knows for the token, of any size */ total: number; at: number }

export const MAX_ROWS = 6;
const MIN_TVL_USD = 1000;   // a pool holding less than this pays nobody anything worth a row
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const usd = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[^\x20-\x7E]/g, "").trim().slice(0, max) : "");

/* eslint-disable @typescript-eslint/no-explicit-any */
export function shapeLp(mint: string, raw: unknown, at = Date.now()): LpBook {
  const body = (raw && typeof raw === "object" ? raw : {}) as { data?: unknown; total?: unknown };
  const seen = new Set<string>(), pools: LpPool[] = [];
  for (const p of Array.isArray(body.data) ? (body.data as any[]) : []) {
    const id = typeof p?.address === "string" ? p.address : "";
    if (!ADDRESS.test(id) || seen.has(id) || p.is_blacklisted === true) continue;
    const x = p.token_x, y = p.token_y;
    // the search also matches by name: only pools that really hold this token count
    const other = x?.address === mint ? y : y?.address === mint ? x : null;
    if (!other || !ADDRESS.test(other.address)) continue;
    const tvlUsd = usd(p.tvl);
    if (tvlUsd < MIN_TVL_USD) continue;
    seen.add(id);
    const fees24hUsd = usd(p.fees?.["24h"]);
    pools.push({
      id, name: text(p.name, 30) || "Pool", against: text(other.symbol, 16) || "?",
      mintX: x.address, mintY: y.address, symbolX: text(x.symbol, 16) || "?", symbolY: text(y.symbol, 16) || "?",
      binStep: usd(p.pool_config?.bin_step), feePct: usd(p.pool_config?.base_fee_pct),
      tvlUsd, volume24hUsd: usd(p.volume?.["24h"]), fees24hUsd, dayYield: fees24hUsd / tvlUsd,
      verified: x?.is_verified === true && y?.is_verified === true,
    });
  }
  pools.sort((a, b) => b.tvlUsd - a.tvlUsd);
  const total = typeof body.total === "number" && body.total >= pools.length ? Math.round(body.total) : pools.length;
  return { mint, at, total, pools: pools.slice(0, MAX_ROWS) };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** A part as a percentage with enough digits to tell small yields apart. */
export function yieldPct(part: number): string {
  if (!(part > 0)) return "0%";
  const p = part * 100;
  return (p >= 10 ? p.toFixed(0) : p >= 1 ? p.toFixed(1) : p >= 0.01 ? p.toFixed(2) : "<0.01") + "%";
}
const money = (v: number) => (v >= 1e6 ? "$" + (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + "M" : v >= 1e3 ? "$" + (v / 1e3).toFixed(v >= 1e5 ? 0 : 1) + "K" : "$" + Math.round(v));

/** One line for the top of the panel: how many pools, the deepest, and what it paid. */
export function lpSummary(b: LpBook): string {
  if (!b.pools.length) return "No Meteora pool holds $1,000 or more of this token.";
  const top = b.pools[0];
  const n = b.pools.length;
  return (n === 1 ? "One Meteora pool takes this token with $1,000 or more in it. It, " : n + " Meteora pools take this token with $1,000 or more in them. The deepest, ") + top.name + ", holds " + money(top.tvlUsd)
    + (top.fees24hUsd > 0 ? "; its providers were paid " + yieldPct(top.dayYield) + " of that in fees over the last day." : " and collected no fees over the last day.");
}

/**
 * One click: the pool a SOL-only deposit goes to without asking — a pool against SOL holding at least $10,000,
 * the one whose fees paid its providers most for what it holds over the last day (a deep one wins a tie). The SOL
 * goes on its side only: it sits below the price and buys the token as the price falls through the range.
 */
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export function oneClickPool(pools: LpPool[]): { pool: LpPool; side: "x" | "y" } | null {
  const ok = pools.filter((p) => (p.mintX === SOL_MINT || p.mintY === SOL_MINT) && p.tvlUsd >= 10_000 && p.volume24hUsd > 0);
  if (!ok.length) return null;
  const best = [...ok].sort((a, b) => b.dayYield - a.dayYield || b.tvlUsd - a.tvlUsd)[0];
  return { pool: best, side: best.mintY === SOL_MINT ? "y" : "x" };
}
