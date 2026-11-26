/**
 * One table for every Solana perp venue we can read: the same market side by side.
 *
 * Only venues where the trader's own wallet signs each order on Solana are listed: Phoenix, Jupiter Perps and
 * GMX-Solana. Venues differ in what they call a market, in how often funding is paid and in what they report. Everything is
 * brought to the same terms here (pure, tested): a yearly funding rate for a long, open interest and volume in
 * dollars, and markets matched by name only when their prices agree (a "SP500" index and a "SPY" fund share a
 * theme, not a price).
 */
export type VenueId = "phoenix" | "jupiter" | "gmx";
export interface VenueInfo { id: VenueId; name: string; model: "order book" | "pool"; url: string; note: string }
export const VENUES: VenueInfo[] = [
  { id: "phoenix", name: "Phoenix", model: "order book", url: "/os", note: "Traded here." },
  { id: "jupiter", name: "Jupiter Perps", model: "pool", url: "https://jup.ag/perps", note: "Trades against the JLP pool at the oracle price: no funding, an hourly borrow fee instead." },
  { id: "gmx", name: "GMX-Solana", model: "pool", url: "https://gmtrade.xyz", note: "Trades against a pool per market at the oracle price, filled by a keeper. Funding between longs and shorts, plus a borrow fee on the larger side." },
];

export interface Quote {
  venue: VenueId;
  /** the venue's own name for the market */
  market: string;
  mark: number | null;
  /** yearly rate a long pays (negative: a long is paid), as a fraction; null where the venue has no funding */
  fundingYear: number | null;
  /** yearly borrow fee each side pays the pool, as a fraction, where the venue charges one instead of funding (Jupiter) */
  borrowYear?: { long: number; short: number } | null;
  oiUsd: number | null; vol24h: number | null; maxLeverage: number | null;
}
export interface Row {
  symbol: string;
  quotes: Quote[];
  /** highest mark over lowest, minus one: how far the venues disagree on price */
  gap: number | null;
  /** cheapest venue to be long / to be short, by funding, when at least two venues have funding */
  bestLong: VenueId | null; bestShort: VenueId | null;
  /** yearly funding difference between those two: what a long on one and a short on the other would earn before fees */
  spreadYear: number | null;
  vol24h: number;
}

const HOURS = 8760;
const num = (v: unknown) => { const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN; return Number.isFinite(n) ? n : null; };

/** Names two venues use for the same underlying. Only applied when the prices agree (or 1000x meme units match). */
const ALIAS: Record<string, string> = {
  XAU: "GOLD", XAG: "SILVER", WBTC: "BTC", SKHYNIX: "SKHY", EUR: "EURUSD", GBP: "GBPUSD",
  KPEPE: "PEPE", "1000PEPE": "PEPE", KBONK: "BONK", "1000BONK": "BONK",
  KSHIB: "SHIB", "1000SHIB": "SHIB", KFLOKI: "FLOKI", "1000FLOKI": "FLOKI",
};
export const canon = (s: string) => { const u = s.toUpperCase().replace(/-PERP$|-USD$|USDT?$(?<=.{6,})/, ""); return ALIAS[u] || u; };
/** Price multiplier for 1000x-denominated meme perp contracts (kPEPE, 1000BONK, etc.). */
export const unitScaleOf = (s: string): number => {
  const u = s.toUpperCase().replace(/-PERP$|-USD$|USDT?$(?<=.{6,})/, "");
  return /^(K|1000)(PEPE|BONK|SHIB|FLOKI)$/.test(u) ? 1000 : 1;
};

/** Our own market rows: funding is a percentage per `fundingInterval` seconds. */
export function fromPhoenix(markets: { symbol: string; mark: number | null; funding: number | null; fundingInterval: number; openInterest: number | null; volume: number | null; maxLeverage: number }[]): Quote[] {
  return markets.map((m) => ({
    venue: "phoenix" as const, market: m.symbol, mark: m.mark,
    fundingYear: m.funding == null ? null : (m.funding / 100) * (3600 / (m.fundingInterval || 3600)) * HOURS,
    oiUsd: m.openInterest != null && m.mark ? m.openInterest * m.mark : null, vol24h: m.volume, maxLeverage: m.maxLeverage || null,
  }));
}
/**
 * GMX-Solana, read from its pools on chain: one pool per market (the deepest with USDC), its open interest and
 * the yearly funding a long pays. The price is only shown when it comes from an oracle of its own, not when we
 * borrowed our own mark to size orders there. Volume is not kept on chain.
 */
export function fromGmx(rows: { symbol: string; price: number | null; ownPrice: boolean; fundingYearLong: number; oiUsd: number; maxLeverage: number | null }[]): Quote[] {
  return rows.map((m) => ({ venue: "gmx" as const, market: m.symbol, mark: m.ownPrice ? m.price : null, fundingYear: m.fundingYearLong, oiUsd: m.oiUsd || null, vol24h: null, maxLeverage: m.maxLeverage }));
}
/**
 * Jupiter Perps: one stats object per market (price and 24h volume) and its pool's borrow rates; no funding by
 * design. perps-api's pool-info gives each side's rate as a percent per hour, already at the pool's utilization
 * (Jupiter's fee docs), paid on the whole position: a year is 8,760 of them.
 */
export function fromJupiter(stats: { symbol: string; stats: unknown; pool?: unknown }[]): Quote[] {
  return stats.map(({ symbol, stats: s, pool }) => {
    const o = (s || {}) as Record<string, unknown>, p = (pool || {}) as Record<string, unknown>;
    const bl = num(p.longBorrowRatePercent), bs = num(p.shortBorrowRatePercent);
    return { venue: "jupiter" as const, market: symbol, mark: num(o.price), fundingYear: null, borrowYear: bl != null && bs != null ? { long: bl / 100 * HOURS, short: bs / 100 * HOURS } : null, oiUsd: null, vol24h: num(o.volume), maxLeverage: null };
  }).filter((q) => q.mark != null);
}

/** Same name and prices within this much: the same market. */
const SAME_PRICE = 0.03;

export function compare(quotes: Quote[]): Row[] {
  const groups = new Map<string, Quote[]>();
  for (const q of quotes) {
    const key = canon(q.market);
    const list = groups.get(key) || [];
    // a second quote from the same venue (an alias collision) or a price that disagrees starts its own row
    const ref = list.find((x) => x.mark && q.mark);
    const norm = (x: Quote) => (x.mark ? x.mark / unitScaleOf(x.market) : null);
    const qNorm = norm(q), refNorm = ref ? norm(ref) : null;
    const clash = list.some((x) => x.venue === q.venue) || (!!refNorm && !!qNorm && Math.abs(qNorm / refNorm - 1) > SAME_PRICE);
    if (clash) { const own = q.venue + ":" + q.market; groups.set(own, [...(groups.get(own) || []), q]); }
    else { list.push(q); groups.set(key, list); }
  }
  const rows: Row[] = [];
  for (const [key, list] of groups) {
    const marks = list.map((q) => q.mark).filter((v): v is number => !!v && v > 0);
    const funded = list.filter((q) => q.fundingYear != null);
    let bestLong: VenueId | null = null, bestShort: VenueId | null = null, spreadYear: number | null = null;
    if (funded.length >= 2) {
      const lo = funded.reduce((a, b) => (b.fundingYear! < a.fundingYear! ? b : a)), hi = funded.reduce((a, b) => (b.fundingYear! > a.fundingYear! ? b : a));
      bestLong = lo.venue; bestShort = hi.venue; spreadYear = hi.fundingYear! - lo.fundingYear!;
    }
    rows.push({
      symbol: key.includes(":") ? list[0].market : key, quotes: list,
      gap: marks.length >= 2 ? Math.max(...marks) / Math.min(...marks) - 1 : null,
      bestLong, bestShort, spreadYear, vol24h: list.reduce((s, q) => s + (q.vol24h || 0), 0),
    });
  }
  return rows.sort((a, b) => b.vol24h - a.vol24h);
}

/**
 * The market a venue's card opens: its busiest one that can be traded from here. Busiest by volume, and by open
 * interest where the venue keeps no volume (GMX). Null when nothing on the venue can be traded right now, so the
 * card says so instead of opening an empty terminal.
 */
export function leadMarket(rows: Row[], venue: VenueId, tradable: (symbol: string) => boolean): string | null {
  let best: string | null = null, size = -1;
  for (const r of rows) {
    const q = r.quotes.find((x) => x.venue === venue);
    if (!q || !tradable(r.symbol)) continue;
    const s = q.vol24h ?? q.oiUsd ?? 0;
    if (s > size) { size = s; best = r.symbol; }
  }
  return best;
}
