/**
 * The symbol switch on a token's trade view and in its fullscreen chart: scoped catalogs and search ranking.
 * Shared by server and browser; nothing here reaches the network.
 */
import type { TrenchAsset } from "./trench.ts";

export type SwitchTab = "all" | "stock" | "preipo" | "starred";

export const switchable = (a: Pick<TrenchAsset, "assetClass"> | null | undefined) =>
  a?.assetClass === "stock" || a?.assetClass === "preipo" || a?.assetClass === "meme";

/** Keep equities separate from DEX tokens, including tokens whose pulse metadata has not caught up. */
export function switchAssets(asset: TrenchAsset | null, equities: TrenchAsset[], tokens: TrenchAsset[]): TrenchAsset[] {
  const equityMints = new Set(equities.map((a) => a.mint));
  const pool = asset?.assetClass === "meme"
    ? tokens.filter((a) => a.assetClass === "meme" && !equityMints.has(a.mint))
    : equities;
  const seen = new Set<string>();
  return [...pool, ...(asset ? [asset] : [])].filter((a) => {
    if (!a.mint || seen.has(a.mint)) return false;
    seen.add(a.mint);
    return true;
  });
}

export function tokenTickers(asset: TrenchAsset, list: TrenchAsset[], stars: ReadonlySet<string>): TrenchAsset[] {
  const seen = new Set<string>();
  const current = list.find((a) => a.mint === asset.mint) ?? asset;
  return [current, ...list.filter((a) => stars.has(a.mint)), ...list.filter((a) => !stars.has(a.mint))]
    .filter((a) => {
      if (seen.has(a.mint)) return false;
      seen.add(a.mint);
      return true;
    }).slice(0, 8);
}

/**
 * The rows for a query: a symbol that starts with it first, then a name that does, then any that contain it (each
 * group in the list's own order, busiest first); one row a mint; at most `limit`.
 */
export function switchRows(list: TrenchAsset[], q: string, tab: SwitchTab, stars: ReadonlySet<string>, limit = 80): TrenchAsset[] {
  const seen = new Set<string>();
  const pool = list.filter((a) => {
    if (!a.mint || seen.has(a.mint)) return false;
    seen.add(a.mint);
    if (tab === "starred") return stars.has(a.mint);
    return tab === "all" ? switchable(a) : a.assetClass === tab;
  });
  const t = q.trim().toLowerCase();
  if (!t) return pool.slice(0, limit);
  const rank = (a: TrenchAsset) => {
    const s = a.symbol.toLowerCase(), n = a.name.toLowerCase();
    if (s.startsWith(t)) return 0;
    if (n.startsWith(t)) return 1;
    if (s.includes(t) || n.includes(t)) return 2;
    return a.mint.toLowerCase() === t ? 3 : -1;
  };
  return pool.map((a, i) => ({ a, r: rank(a), i })).filter((x) => x.r >= 0)
    .sort((x, y) => x.r - y.r || x.i - y.i).slice(0, limit).map((x) => x.a);
}
