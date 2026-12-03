/**
 * The symbol switch on a share's trade view and in its fullscreen chart (owner, 4 Dec 2026: "change the stock
 * without going back, and from fullscreen too"): which shares and Pre-IPO tokens the list shows for what is typed.
 * Shared by server and browser; nothing here reaches the network.
 */
import type { TrenchAsset } from "./trench.ts";

export type SwitchTab = "all" | "stock" | "preipo" | "starred";

/** the switch is offered on shares and Pre-IPO tokens */
export const switchable = (a: Pick<TrenchAsset, "assetClass"> | null | undefined) => a?.assetClass === "stock" || a?.assetClass === "preipo";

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
