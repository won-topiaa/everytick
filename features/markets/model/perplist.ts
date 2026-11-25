/**
 * The perps list: one row per market, with every venue that lists it on the row.
 *
 * The page was a table of Phoenix's markets and, under its 110 rows, a second block of cards for Jupiter Perps and
 * GMX-Solana, most of them the same markets again. A market is one thing: it gets one row, the venues are tags on
 * it, and a market only another venue lists is a row like any other.
 */
export interface VenueIn { venue: string; symbol: string; name?: string | null; price?: number | null; maxLeverage?: number | null; oiUsd?: number | null }
export interface VenueTag { venue: string; label: string; symbol: string; maxLeverage: number | null }
export interface ElsewhereRow { symbol: string; name: string; price: number | null; oiUsd: number; tags: VenueTag[] }

const LABEL: Record<string, string> = { jupiter: "Jupiter", gmx: "GMX" };
const tag = (v: VenueIn): VenueTag => ({ venue: v.venue, label: LABEL[v.venue] || v.venue, symbol: v.symbol, maxLeverage: typeof v.maxLeverage === "number" && v.maxLeverage > 0 ? Math.floor(v.maxLeverage) : null });

/**
 * `canon` turns a venue's spelling of a market into ours (features/perps/model/venues.ts), so "WBTC" on one venue and "BTC" on ours
 * are the same row. Returns the other venues of each of our markets, and the markets only other venues list
 * (deepest first).
 */
export function joinVenues(ours: string[], others: VenueIn[], canon: (symbol: string) => string): { also: Record<string, VenueTag[]>; elsewhere: ElsewhereRow[] } {
  const mine = new Set(ours.map(canon));
  const also: Record<string, VenueTag[]> = {};
  const rest = new Map<string, ElsewhereRow>();
  for (const v of others) {
    if (!v || !v.symbol || v.venue === "phoenix") continue;
    const key = canon(v.symbol);
    if (mine.has(key)) { (also[key] ||= []).some((t) => t.venue === v.venue) || also[key].push(tag(v)); continue; }
    const row = rest.get(key) || { symbol: key, name: v.name || key, price: null, oiUsd: 0, tags: [] };
    if (!row.tags.some((t) => t.venue === v.venue)) row.tags.push(tag(v));
    if (row.price == null && typeof v.price === "number") row.price = v.price;
    row.oiUsd += typeof v.oiUsd === "number" && v.oiUsd > 0 ? v.oiUsd : 0;
    rest.set(key, row);
  }
  return { also, elsewhere: [...rest.values()].sort((a, b) => b.oiUsd - a.oiUsd || a.symbol.localeCompare(b.symbol)) };
}
