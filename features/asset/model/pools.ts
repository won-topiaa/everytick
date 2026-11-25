/**
 * Where a token's liquidity sits, pool by pool.
 *
 * The one "liquidity" figure a token carries hides what matters when trading it: how many pools there are, how
 * much is in each, and how much of it is in a single place. This shapes a list of pairs (as DEX Screener's
 * token-pairs endpoint returns them) into that picture. Nothing here reaches the network.
 *
 * Only USD amounts are taken from the pairs. Their prices are not: a Token-2022 mint with a scaled UI amount is
 * quoted per raw unit by some sources and per displayed unit by others (PreStocks' ANTHROPIC: about 890 against
 * about 87.5), so a price from here must never be put beside a price from our own token data.
 */
export interface CurvePool { id: string; dex: string; kind: string; quoteMint: string; launchpad: string | null }
export interface Pool {
  /** the pool's account address */
  id: string;
  dex: string;
  /** the pool design when the source names it: "CLMM", "DLMM", "CPMM", "wp"… */
  kind: string | null;
  /** what the token trades against here */
  against: string;
  liquidityUsd: number;
  volume24hUsd: number;
  volumeReported?: boolean;
  /** this pool's part of the liquidity listed, 0..1 */
  share: number;
}
export interface PoolBook {
  mint: string;
  launchpad?: string | null;
  /** deepest first, at most MAX_ROWS */
  pools: Pool[];
  /** pools beyond the rows shown, summed */
  rest: { count: number; liquidityUsd: number; pools?: Pool[] };
  totalUsd: number;
  volume24hUsd: number;
  /** pools of other tokens that are priced in this one: liquidity that holds the token but is not a market for it */
  quotedIn: { count: number; liquidityUsd: number };
  at: number;
}

export const MAX_ROWS = 8;
const DUST_USD = 1000; // These markets go in the expandable smaller-pools list.
const DEX: Record<string, string> = { raydium: "Raydium", meteora: "Meteora", orca: "Orca", pumpswap: "PumpSwap", pumpfun: "pump.fun", pancakeswap: "PancakeSwap", phoenix: "Phoenix", lifinity: "Lifinity", openbook: "OpenBook", fluxbeam: "FluxBeam", manifest: "Manifest" };
const usd = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const text = (v: unknown) => (typeof v === "string" ? v : "");
// looked up as its own entry only: a source that named a venue "constructor" would otherwise get a function back
const dexName = (id: string) => (Object.hasOwn(DEX, id.toLowerCase()) ? DEX[id.toLowerCase()] : id ? id[0].toUpperCase() + id.slice(1) : "Unknown");

interface RawPair { chainId?: unknown; dexId?: unknown; pairAddress?: unknown; labels?: unknown; baseToken?: { address?: unknown; symbol?: unknown }; quoteToken?: { address?: unknown; symbol?: unknown }; liquidity?: { usd?: unknown } | null; volume?: { h24?: unknown } | null }

// Directory identifiers and pool designs are distinct fields. Some venues put both in the ID.
export function poolIdentity(id: string, labels: string[]) {
  const key = id.toLowerCase().replace(/[. _-]/g, "");
  if (["meteoradbc", "metdbc", "dynamicbondingcurve"].includes(key)) return { dex: "Meteora", kind: "DBC" };
  if (["launchlab", "raydiumlaunchlab"].includes(key)) return { dex: "Raydium", kind: "LaunchLab" };
  const aliases: Record<string, string> = key === "meteora"
    ? { DYN2: "DAMM v2", DAMMV2: "DAMM v2", DLMM: "DLMM", DBC: "DBC" }
    : key === "raydium" ? { LAUNCHLAB: "LaunchLab", CPMM: "CPMM", CLMM: "CLMM", AMMV4: "AMM v4" } : {};
  for (const label of labels) {
    const design = label.toUpperCase().replace(/[ -]/g, "");
    if (Object.hasOwn(aliases, design)) return { dex: dexName(id), kind: aliases[design] };
  }
  return { dex: dexName(id), kind: labels[0] ?? null };
}

export function shapePools(mint: string, pairs: unknown, at = Date.now(), curve?: CurvePool & { against: string }): PoolBook {
  const own: Omit<Pool, "share">[] = [];
  const smaller: Omit<Pool, "share">[] = [];
  const quotedIn = { count: 0, liquidityUsd: 0 };
  const seen = new Set<string>();
  for (const raw of Array.isArray(pairs) ? (pairs as RawPair[]) : []) {
    if (!raw || raw.chainId !== "solana") continue;
    const id = text(raw.pairAddress);
    if (!id || seen.has(id)) continue;
    const base = text(raw.baseToken?.address), quote = text(raw.quoteToken?.address);
    const liquidityUsd = usd(raw.liquidity?.usd), volume24hUsd = usd(raw.volume?.h24);
    const labels = Array.isArray(raw.labels) ? raw.labels.filter((l): l is string => typeof l === "string") : [];
    const venue = poolIdentity(text(raw.dexId), labels);
    const tradingCurve = base === mint && (venue.kind === "DBC" || venue.kind === "LaunchLab") && volume24hUsd > 0;
    if (liquidityUsd === 0 && volume24hUsd === 0) continue;
    const small = !tradingCurve && liquidityUsd < DUST_USD && volume24hUsd < DUST_USD;
    seen.add(id);
    if (base === mint) {
      (small ? smaller : own).push({ id, ...venue, against: text(raw.quoteToken?.symbol) || "?", liquidityUsd, volume24hUsd });
    } else if (!small && quote === mint) { quotedIn.count += 1; quotedIn.liquidityUsd += liquidityUsd; }
  }
  if (curve && !seen.has(curve.id)) own.push({ id: curve.id, dex: curve.dex, kind: curve.kind, against: curve.against, liquidityUsd: 0, volume24hUsd: 0, volumeReported: false });
  const byDepth = (a: Omit<Pool, "share">, b: Omit<Pool, "share">) => b.liquidityUsd - a.liquidityUsd || b.volume24hUsd - a.volume24hUsd;
  own.sort(byDepth);
  smaller.sort(byDepth);
  const all = [...own, ...smaller];
  const totalUsd = all.reduce((s, p) => s + p.liquidityUsd, 0);
  const shown = all.slice(0, Math.min(MAX_ROWS, own.length || 1)), hidden = all.slice(shown.length);
  const withShare = (p: Omit<Pool, "share">): Pool => ({ ...p, share: totalUsd > 0 ? p.liquidityUsd / totalUsd : 0 });
  return {
    mint, at, totalUsd, quotedIn,
    volume24hUsd: all.reduce((s, p) => s + p.volume24hUsd, 0),
    pools: shown.map(withShare),
    rest: { count: hidden.length, pools: hidden.map(withShare), liquidityUsd: hidden.reduce((s, p) => s + p.liquidityUsd, 0) },
  };
}

/** One line for the top of the panel: how much, in how many places, and how concentrated. */
export function poolSummary(b: PoolBook): string {
  const n = b.pools.length + b.rest.count;
  if (!n) return "No active pool has been reported for this token yet.";
  const top = b.pools[0];
  // pools the source lists with trading but no figure for what they hold: say that, not "$0K … 0% of it"
  if (!(b.totalUsd > 0)) return n === 1 ? `One pool on ${top.dex} trades this token; how much it holds is not reported.` : `${n} pools trade this token; how much they hold is not reported.`;
  const money = b.totalUsd >= 1e6 ? "$" + (b.totalUsd / 1e6).toFixed(b.totalUsd >= 1e7 ? 0 : 1) + "M" : "$" + Math.round(b.totalUsd / 1e3) + "K";
  if (n === 1) return `${money} in a single pool on ${top.dex}.`;
  const pct = Math.round(top.share * 100);
  return `${money} across ${n} pools; ${pct}% of it in one ${top.dex} pool.`;
}
