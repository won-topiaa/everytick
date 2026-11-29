/**
 * The phone's first screen (owner, 29 Nov 2026, with TradingView's app beside it: "on a phone, open on a watchlist of
 * the markets I chose, not on a chart"). Pure: which markets a list shows and in what order, a market's move today,
 * the cards and movers of Explore, and whether the address asks for a board instead.
 */
import type { Category, MarketRow } from "@/features/perps/useLive";

export type HomeTab = "watch" | "explore";
export type WatchList = "watch" | "volume" | "gainers" | "losers";
export const LISTS: readonly { id: WatchList; name: string }[] = [
  { id: "watch", name: "Watchlist" },
  { id: "volume", name: "Most traded" },
  { id: "gainers", name: "Gainers" },
  { id: "losers", name: "Losers" },
];
/** Explore's shelves, in this order; a category with no market is left out */
export const SHELVES: readonly { id: Category; name: string }[] = [
  { id: "Crypto", name: "Crypto" },
  { id: "Stocks", name: "Stocks" },
  { id: "Commodities", name: "Commodities" },
  { id: "FX", name: "FX" },
  { id: "Pre-IPO", name: "Pre-IPO" },
];

/** a market that is still traded: the Legacy ones are winding down */
const live = (m: MarketRow) => m.category !== "Legacy" && m.mark != null;

/** The markets a list shows: the trader's own (perps by symbol, tokens by tk:<mint>, in their order), or ranked. */
export function listIds(list: WatchList, favs: readonly string[], markets: readonly MarketRow[], n = 30): string[] {
  if (list === "watch") return [...favs];
  const rows = markets.filter(live);
  if (list === "volume") return rows.filter((m) => m.volume != null).sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0)).slice(0, n).map((m) => m.symbol);
  const up = list === "gainers";
  return rows.filter((m) => m.change != null && (up ? m.change > 0 : m.change < 0))
    .sort((a, b) => (up ? (b.change ?? 0) - (a.change ?? 0) : (a.change ?? 0) - (b.change ?? 0))).slice(0, n).map((m) => m.symbol);
}

/** The move today in the market's own units: from the previous close when it is known, else from the change. */
export function moveOf(m: Pick<MarketRow, "mark" | "prev" | "change">): number | null {
  if (m.mark == null || !Number.isFinite(m.mark)) return null;
  if (m.prev != null && m.prev > 0) return m.mark - m.prev;
  if (m.change != null && m.change > -1) return m.mark - m.mark / (1 + m.change);
  return null;
}

/** A shelf of Explore: the category's most traded markets. */
export function shelf(markets: readonly MarketRow[], category: Category, n = 8): MarketRow[] {
  return markets.filter((m) => live(m) && m.category === category).sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0)).slice(0, n);
}

/** The day's biggest moves up and down among markets that trade (thin ones left out: under $100k of volume). */
export function movers(markets: readonly MarketRow[], n = 5): { up: MarketRow[]; down: MarketRow[] } {
  const rows = markets.filter((m) => live(m) && m.change != null && (m.volume ?? 0) >= 100_000);
  return {
    up: rows.filter((m) => m.change! > 0).sort((a, b) => b.change! - a.change!).slice(0, n),
    down: rows.filter((m) => m.change! < 0).sort((a, b) => a.change! - b.change!).slice(0, n),
  };
}

/** The address asks for something on a board (a shared board, a market, a place, a tool, a token): open there. */
export function opensOnBoard(search: string): boolean {
  const q = new URLSearchParams(search);
  return ["ws", "market", "board", "add", "token"].some((k) => q.has(k));
}
