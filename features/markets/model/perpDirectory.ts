import type { MarketRow } from "../../perps/useLive";
import type { PreIpoToken } from "./preipo";
import { earningsSoon } from "./sectors.ts";

export const marketGroups = ["All", "Featured", "Indices", "Crypto", "Equities", "ETFs", "Pre-IPO", "Commodities", "FX", "Upcoming earnings"] as const;
export type MarketGroup = typeof marketGroups[number];
export const marketColumns = [
  ["symbol", "Market"], ["maxLeverage", "Max lev."], ["price", "Price"], ["change", "24h change"],
  ["volume", "24h volume"], ["oi", "Open interest"], ["cap", "Market cap"], ["hourly", "1h funding"],
] as const;
export type Column = typeof marketColumns[number][0];
export type Ordering = { key: Column; asc: boolean };
export function stat(m: MarketRow, key: Exclude<Column, "symbol">): number | null {
  const price = m.mark || m.mid || null;
  switch (key) {
    case "price": return price;
    case "oi": return price != null && m.openInterest != null ? price * m.openInterest : null;
    case "cap": return price != null && m.circulatingSupply ? price * m.circulatingSupply : null;
    case "hourly": return m.funding != null && m.fundingInterval > 0 ? m.funding * 3600 / m.fundingInterval : null;
    default: return m[key] ?? null;
  }
}
export function marketRows(markets: MarketRow[], query: string, group: MarketGroup, order: Ordering, now = new Date()) {
  const q = query.trim().toLowerCase();
  const source = group === "Upcoming earnings" ? earningsSoon(markets, now) : markets;
  const matches = source.filter(m => {
    if (q && ![m.symbol, m.name].some(s => s?.toLowerCase().includes(q))) return false;
    switch (group) {
      case "All": case "Upcoming earnings": return true;
      case "Featured": return m.tags?.includes("featured");
      case "ETFs": return m.tags?.includes("etf");
      case "Equities": return m.category === "Stocks" && !m.tags?.includes("etf");
      default: return m.category === group;
    }
  });
  return matches.sort((a, b) => {
    const dir = order.asc ? 1 : -1;
    if (order.key === "symbol") return dir * a.symbol.localeCompare(b.symbol);
    const left = stat(a, order.key), right = stat(b, order.key);
    if (left == null || right == null) return left == null && right == null ? a.symbol.localeCompare(b.symbol) : left == null ? 1 : -1;
    return (left - right) * dir || a.symbol.localeCompare(b.symbol);
  });
}

/** Filters and sorts verified PreStocks spot tokens for the Pre-IPO directory tab alongside any Pre-IPO perps. */
export function preIpoRows(
  preipo: readonly PreIpoToken[],
  query: string,
  order: Ordering,
  existingSymbols: ReadonlySet<string> = new Set(),
): PreIpoToken[] {
  const q = query.trim().toLowerCase();
  const matches = preipo.filter((p) => {
    if (existingSymbols.has(p.symbol.toUpperCase())) return false;
    if (q && ![p.symbol, p.company].some((s) => s?.toLowerCase().includes(q))) return false;
    return true;
  });
  const dir = order.asc ? 1 : -1;
  const val = (p: PreIpoToken): number | null => {
    switch (order.key) {
      case "maxLeverage": return 1;
      case "price": return p.price;
      case "change": return p.change24h != null ? p.change24h / 100 : null;
      case "volume": return p.volume24h;
      case "oi": return p.liquidity;
      case "cap": return p.mcap;
      case "hourly": return null;
      default: return null;
    }
  };
  return matches.sort((a, b) => {
    if (order.key === "symbol") return dir * a.symbol.localeCompare(b.symbol);
    const left = val(a), right = val(b);
    if (left == null || right == null) return left == null && right == null ? a.symbol.localeCompare(b.symbol) : left == null ? 1 : -1;
    return (left - right) * dir || a.symbol.localeCompare(b.symbol);
  });
}
