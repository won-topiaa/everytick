/**
 * Prediction markets through Jupiter's Prediction Market API (api.jup.ag/prediction/v1, beta): Polymarket's and
 * Kalshi's events, bought and sold as YES/NO contracts that pay $1 each when right, from the trader's own wallet.
 *
 * Every call goes from the trader's browser, never through our servers: Jupiter does not serve the United States
 * or South Korea, and a request from our machines in Frankfurt or Tokyo would carry a visitor past that line. A
 * refusal for the region is shown as such, not retried.
 *
 * Prices and dollar amounts come as micro-dollars (1 000 000 = $1). Nothing here reaches the network.
 */
export const PREDICT_API = "https://api.jup.ag/prediction/v1";
export type Provider = "polymarket" | "kalshi";
export const PROVIDERS: { id: Provider; name: string }[] = [{ id: "polymarket", name: "Polymarket" }, { id: "kalshi", name: "Kalshi" }];
/** The categories the API files events under, in the order a trader scans them. */
export const CATEGORIES: { id: string; label: string }[] = [
  { id: "trending", label: "Trending" }, { id: "crypto", label: "Crypto" }, { id: "sports", label: "Sports" }, { id: "politics", label: "Politics" },
  { id: "economics", label: "Economics" }, { id: "finance", label: "Finance" }, { id: "tech", label: "Tech" }, { id: "culture", label: "Culture" },
];
/** Jupiter's own floor for an order. */
export const MIN_ORDER_USD = 5;
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export const usd = (micro: unknown) => { const n = Number(micro); return Number.isFinite(n) ? n / 1e6 : 0; };
/** A contract's price as the market reads it: cents, 1 to 99. */
export const cents = (micro: unknown) => { const c = usd(micro) * 100; return c > 0 && c < 1 ? "<1¢" : c > 99 ? ">99¢" : Math.round(c) + "¢"; };

export interface RawMarket { clobTokenIds?: string[]; marketId: string; title?: string; status?: string; result?: string | null; closeTime?: number; pricing?: { buyYesPriceUsd: number; buyNoPriceUsd: number; sellYesPriceUsd: number; sellNoPriceUsd: number; volume: number }; outcomes?: string[]; team?: { name?: string; imageUrl?: string; abbreviation?: string } | null; sportsMarketType?: string }
export interface RawEvent { eventId: string; isActive?: boolean; isLive?: boolean; category?: string; metadata?: { title?: string; subtitle?: string; closeTime?: string | null; imageUrl?: string; league?: string; series?: string }; markets?: RawMarket[]; volumeUsd?: string; volume24hr?: string; beginAt?: string | number | null }
/** A team a market is about (a game's moneyline): its name, short name and logo as the venue publishes them. */
export interface Team { name: string; short: string; logo: string | null }
/** Where a market's price history is read: Polymarket by its YES token, Kalshi by its series and ticker. */
export type HistoryKey = { provider: "polymarket"; token: string } | { provider: "kalshi"; series: string; ticker: string };
export interface Market {
  id: string;
  title: string;
  open: boolean;
  yes: number;
  no: number;
  sellYes: number;
  sellNo: number;
  closes: number | null;
  team: Team | null;
  history: HistoryKey | null;
  volume?: number;
  liquidity?: number;
  rules?: string;
  outcomes?: string[];
  tokenId?: string;
  ticker?: string;
  series?: string;
}
/** `game`: two teams, one market each (a match); the block draws it as a match, not as a list. */
export interface Event {
  id: string;
  title: string;
  subtitle?: string;
  description?: string;
  live: boolean;
  category: string;
  league: string;
  logo: string | null;
  volume: number;
  volume24h: number;
  liquidity?: number;
  closes: number | null;
  starts: number | null;
  game: boolean;
  url?: string;
  markets: Market[];
}
/** an image the venue publishes, kept only when it is an https address */
const image = (u: unknown) => (typeof u === "string" && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : null);

/**
 * An event as the block shows it: its open markets, the most likely first. A market with no price on either side
 * cannot be bought and is left out; an event with none left is too.
 */
export function shapeEvent(e: RawEvent): Event | null {
  const series = e.metadata?.series && e.metadata.series !== "polymarket" ? e.metadata.series : e.eventId.startsWith("KX") ? e.eventId.split("-")[0] : "";
  const historyOf = (m: RawMarket): HistoryKey | null => {
    // a game's two markets share one Polymarket market: each side's token sits at its outcome's place
    const o = m.outcomes || [], side = o.length === 2 && !(o[0] === "Yes" && o[1] === "No") ? o.indexOf(m.title || "") : 0;
    const token = m.clobTokenIds?.[side < 0 ? 0 : side];
    if (e.eventId.startsWith("POLY-") && token && /^\d{6,90}$/.test(token)) return { provider: "polymarket", token };
    if (series && /^[A-Z0-9][A-Z0-9.\-]{0,79}$/.test(m.marketId) && /^[A-Z0-9][A-Z0-9.\-]{0,39}$/.test(series)) return { provider: "kalshi", series, ticker: m.marketId };
    return null;
  };
  const markets = (e.markets || []).filter((m) => m.status === "open" && m.pricing && (m.pricing.buyYesPriceUsd > 0 || m.pricing.buyNoPriceUsd > 0)).map((m): Market => {
    const h = historyOf(m);
    return {
      id: m.marketId, title: m.title || "", open: true,
      yes: usd(m.pricing!.buyYesPriceUsd), no: usd(m.pricing!.buyNoPriceUsd), sellYes: usd(m.pricing!.sellYesPriceUsd), sellNo: usd(m.pricing!.sellNoPriceUsd),
      volume: Number.isFinite(Number(m.pricing!.volume)) ? Number(m.pricing!.volume) : undefined,
      outcomes: m.outcomes && m.outcomes.length === 2 ? m.outcomes : undefined,
      tokenId: h?.provider === "polymarket" ? h.token : undefined,
      ticker: h?.provider === "kalshi" ? h.ticker : undefined,
      series: h?.provider === "kalshi" ? h.series : undefined,
      closes: m.closeTime ? m.closeTime * 1000 : null,
      history: h,
      team: m.team?.name ? { name: m.team.name, short: (m.team.abbreviation || m.team.name.slice(0, 3)).toUpperCase(), logo: image(m.team.imageUrl) } : null,
    };
  });
  if (!markets.length) return null;
  // a game keeps the venue's order (the title's order: away, then home); anything else, the most likely first
  const game = markets.length === 2 && markets.every((m) => m.team) && (e.markets || []).every((m) => !m.sportsMarketType || m.sportsMarketType === "moneyline");
  if (!game) markets.sort((a, b) => b.yes - a.yes);
  const trimmed = game ? markets : markets.slice(0, 24);
  const close = e.metadata?.closeTime ? Date.parse(e.metadata.closeTime) : NaN;
  const begin = typeof e.beginAt === "number" ? e.beginAt * 1000 : e.beginAt ? Date.parse(e.beginAt) : NaN;
  return {
    id: e.eventId, title: e.metadata?.title || e.eventId, live: !!e.isLive, category: e.category || "", league: e.metadata?.league || "", logo: image(e.metadata?.imageUrl),
    volume: usd(e.volumeUsd), volume24h: usd(e.volume24hr), closes: Number.isFinite(close) ? close : null, starts: Number.isFinite(begin) ? begin : null, game, markets: trimmed,
  };
}

/**
 * What a buy of `spend` dollars at `price` comes to: the contracts it buys before the venue's fee (an estimate:
 * the fee depends on the price and the size, and the fill on the book), what they pay if right ($1 each) and the
 * gain on the stake.
 */
export function estimate(spend: number, price: number): { contracts: number; payout: number; gain: number } | null {
  if (!(spend > 0) || !(price > 0) || price >= 1) return null;
  const contracts = spend / price;
  return { contracts, payout: contracts, gain: contracts - spend };
}
/** The chance the market gives, from the price of YES. */
export function chance(yes: number): string {
  if (yes > 0 && yes < 0.01) return "<1%";
  if (yes > 0.99 && yes < 1) return ">99%";
  return Math.round(Math.max(0, Math.min(1, yes)) * 100) + "%";
}
/** Decimal payout multiplier for a contract priced at `price` (0.40 → "2.50×"). */
export function multiplier(price: number): string {
  if (!(price > 0 && price < 1)) return "—";
  const m = 1 / price;
  return (m >= 100 ? Math.round(m).toString() : m >= 10 ? m.toFixed(1) : m.toFixed(2)) + "×";
}
/** Net percentage return if the contract settles at $1 (0.40 → "+150%"). */
export function roiPct(price: number): string {
  if (!(price > 0 && price < 1)) return "—";
  const r = (1 / price - 1) * 100;
  return "+" + (r >= 100 ? Math.round(r).toLocaleString("en-US") : r >= 10 ? r.toFixed(0) : r.toFixed(1)) + "%";
}
/** Bid-ask spread in cents for a market side. */
export function spreadCents(ask: number, bid: number): string {
  if (!(ask > 0 && bid > 0 && ask >= bid)) return "—";
  const diff = (ask - bid) * 100;
  if (diff < 0.1) return "<0.1¢";
  return (diff < 2 ? diff.toFixed(1) : Math.round(diff).toString()) + "¢";
}
/** Compact countdown until market close. */
export function countdown(closeMs: number | null, now = Date.now()): string {
  if (!closeMs || !Number.isFinite(closeMs)) return "";
  const diff = closeMs - now;
  if (diff <= 0) return "Ended";
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return Math.max(1, mins) + "m left";
  const hours = Math.floor(mins / 60);
  if (hours < 48) return hours + "h " + (mins % 60) + "m";
  const days = Math.floor(hours / 24);
  if (days < 60) return days + "d " + (hours % 24) + "h";
  return new Date(closeMs).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** Why an order cannot be sent, in words for the trader; null when it can. */
export function refuseOrder(o: { wallet: string; spend: number; price: number; open: boolean }): string | null {
  if (!o.wallet) return "Connect a wallet first.";
  if (!o.open) return "This market is closed.";
  if (!(o.spend > 0) || !Number.isFinite(o.spend)) return "Enter an amount.";
  if (o.spend < MIN_ORDER_USD) return "The least an order takes is $" + MIN_ORDER_USD + ".";
  if (!(o.price > 0 && o.price < 1)) return "This side has no price right now.";
  return null;
}

/**
 * A refusal for the trader's region, told apart from any other failure. Jupiter reads events for anyone but refuses
 * to trade for a blocked region with a 400 that says so ("Trading is not available in your region", 17 Nov).
 */
export function regionBlocked(status: number, body: string): boolean {
  if (status === 451) return true;
  return (status === 400 || status === 403) && /\bregion\b|jurisdiction|country is|geo-?block/i.test(body);
}
/** Jupiter's error body, as one sentence. */
export function errorText(body: string, fallback: string): string {
  try { const j = JSON.parse(body); const m = j?.error?.message || j?.message || j?.error; if (typeof m === "string" && m.trim()) return m.trim().replace(/\.?$/, "."); } catch { /* not json */ }
  return fallback;
}

export interface RawPosition { pubkey: string; marketId: string; isYes: boolean; contractsDecimal?: string; totalCostUsd?: string; valueUsd?: string; pnlUsd?: string; avgPriceUsd?: string; markPriceUsd?: string; claimable?: boolean; claimed?: boolean; payoutUsd?: string; tradable?: boolean; eventMetadata?: { title?: string }; marketMetadata?: { title?: string } }
export interface Holding { id: string; title: string; side: "Yes" | "No"; contracts: number; cost: number; value: number; pnl: number; avg: number; mark: number; claimable: boolean; payout: number; tradable: boolean }
export function shapePosition(p: RawPosition): Holding {
  const event = p.eventMetadata?.title || "", market = p.marketMetadata?.title || "";
  return {
    id: p.pubkey, title: market && event && market !== event ? event + " · " + market : event || market || p.marketId, side: p.isYes ? "Yes" : "No",
    contracts: Number(p.contractsDecimal) || 0, cost: usd(p.totalCostUsd), value: usd(p.valueUsd), pnl: usd(p.pnlUsd), avg: usd(p.avgPriceUsd), mark: usd(p.markPriceUsd),
    claimable: !!p.claimable && !p.claimed, payout: usd(p.payoutUsd), tradable: p.tradable !== false,
  };
}

// ---- price history (features/predict/server/history.ts reads it; the block draws it) ----
export type Range = "1d" | "1w" | "1m" | "all";
export const RANGES: { id: Range; label: string; words: string }[] = [{ id: "1d", label: "1D", words: "today" }, { id: "1w", label: "1W", words: "this week" }, { id: "1m", label: "1M", words: "this month" }, { id: "all", label: "All", words: "since it opened" }];
export const isRange = (v: unknown): v is Range => v === "1d" || v === "1w" || v === "1m" || v === "all";
/** One point of a chance over time: seconds, and the YES price as a fraction (0.42 = 42%). */
export interface Point { t: number; p: number }
/** Polymarket's prices-history: `{ history: [{ t, p }] }`, oldest first. */
export function fromPolymarket(j: unknown): Point[] {
  const h = (j as { history?: { t?: unknown; p?: unknown }[] } | null)?.history;
  return (Array.isArray(h) ? h : []).map((x) => ({ t: Number(x.t), p: Number(x.p) })).filter((x) => Number.isFinite(x.t) && x.p >= 0 && x.p <= 1);
}
/**
 * Kalshi's candlesticks: the last trade's price in the period, or, with no trade, the middle of the YES bid and ask
 * at its close (a quiet hour still has a price).
 */
export function fromKalshi(j: unknown): Point[] {
  const c = (j as { candlesticks?: { end_period_ts?: unknown; price?: { close_dollars?: unknown }; yes_bid?: { close_dollars?: unknown }; yes_ask?: { close_dollars?: unknown } }[] } | null)?.candlesticks;
  const out: Point[] = [];
  for (const x of Array.isArray(c) ? c : []) {
    const t = Number(x.end_period_ts);
    let p = Number(x.price?.close_dollars);
    if (!(p >= 0 && p <= 1) || x.price?.close_dollars == null) {
      const b = Number(x.yes_bid?.close_dollars), a = Number(x.yes_ask?.close_dollars);
      p = b > 0 && a > 0 && a <= 1 ? (a + b) / 2 : NaN;
    }
    if (Number.isFinite(t) && p >= 0 && p <= 1) out.push({ t, p });
  }
  return out;
}
/** The change over the range in points of chance (0.42 → 0.55 is +13). */
export const movePts = (pts: Point[]) => (pts.length >= 2 ? Math.round((pts[pts.length - 1].p - pts[0].p) * 100) : 0);
/**
 * The history with the market's price now as its last point. A venue's history lags a game in play by minutes (it
 * read 31% while the book stood at 68%, 17 Nov); the line ends where the ticket's price is.
 */
export function withNow(pts: Point[], now: number, at = Date.now() / 1000): Point[] {
  if (!(now > 0 && now < 1)) return pts;
  const last = pts[pts.length - 1];
  if (last && last.t >= at - 1) return pts;
  return [...pts, { t: Math.floor(at), p: now }];
}
