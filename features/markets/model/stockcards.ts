/**
 * The Stocks page lists companies, not instruments. A company can be traded two ways here: as a share held in the
 * wallet (a tokenized share, or a pre-IPO token) and as a perp with leverage. One card per company says which of
 * the two exist and opens the one a person looking at "stocks" expects first: the share when there is one.
 *
 * Before this the page was a list of perps with a switch that turned it into a list of spot shares, and the
 * pre-IPO tokens were a third list above both: three lists, three destinations, and SpaceX in two of them.
 */
import type { DayReference } from "../../stocks/model/references.ts";
import { isLegacyPreIpo } from "./preipo.ts";
import { marketHref } from "../../../lib/sitemap.ts";
export interface PerpSide { symbol: string; price: number | null; change: number | null; volume: number; openInterestUsd: number; maxLeverage: number; href: string }
export interface SpotSide { dayReference?:DayReference; mint: string; symbol: string; price: number | null; change: number | null; volume: number; liquidity: number; href: string }
export interface StockCard {
  key: string;
  ticker: string;            // what the card is called: the perp's ticker when there is one (it is the exchange's), else the token's
  name: string;
  logoSymbol: string | null; // a market logo we ship or the venue has
  icon: string | null;       // a token's own icon, when there is no market logo
  preIpo: boolean;
  earnings: string | null;
  spot: SpotSide | null;
  perp: PerpSide | null;
  /** what the card itself opens and whose price it shows */
  lead: "spot" | "perp";
}
export interface PerpIn { symbol: string; name?: string | null; category?: string | null; mark?: number | null; mid?: number | null; change?: number | null; volume?: number | null; openInterest?: number | null; maxLeverage?: number | null; earnings?: string | null; logo?: string | null }
export interface ShareIn { mint: string; symbol?: string | null; price?: number | null; change24h?: number | null; vol24h?: number | null; liquidity?: number | null }
export interface PreIn { mint: string; symbol: string; company: string; icon?: string | null; price?: number | null; change24h?: number | null; volume24h?: number | null; liquidity?: number | null }

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const orNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
export const perpHref = (symbol: string) => marketHref(symbol);
export const spotHref = (mint: string) => "/os?token=" + encodeURIComponent(mint);

function perpSide(m: PerpIn): PerpSide {
  const price = orNull(m.mark) ?? orNull(m.mid);
  return { symbol: m.symbol, price, change: orNull(m.change), volume: num(m.volume), openInterestUsd: num(m.openInterest) * num(price), maxLeverage: num(m.maxLeverage) || 1, href: perpHref(m.symbol) };
}
/** token sources give the day's change in percent; the card speaks in fractions like the perps do */
const frac = (pct: unknown) => (typeof pct === "number" && Number.isFinite(pct) ? pct / 100 : null);

/** A listed company: its perp, and its tokenized share when one exists. */
export function listedCard(m: PerpIn, share: ShareIn | null | undefined): StockCard {
  const spot: SpotSide | null = share?.mint ? { mint: share.mint, symbol: share.symbol || m.symbol, price: orNull(share.price), change: frac(share.change24h), volume: num(share.vol24h), liquidity: num(share.liquidity), href: spotHref(share.mint) } : null;
  return { key: m.symbol, ticker: m.symbol, name: m.name || m.symbol, logoSymbol: m.symbol, icon: null, preIpo: false, earnings: m.earnings || null, spot, perp: perpSide(m), lead: spot ? "spot" : "perp" };
}

/**
 * Private companies: every pre-IPO token, joined with the pre-IPO perp of the same company when there is one
 * (the tickers differ: the SpaceX token is SPACEX, its perp SPCX — so the join is by ticker or by company name),
 * then the pre-IPO perps no token matched.
 */
export function preIpoCards(tokens: PreIn[], perps: PerpIn[]): StockCard[] {
  const left = perps.filter((p) => !isLegacyPreIpo(p.symbol));
  const out: StockCard[] = tokens.filter((t) => !isLegacyPreIpo(t.symbol, t.mint)).map((t) => {
    const i = left.findIndex((m) => same(m.symbol, t.symbol) || same(m.name, t.company));
    const m = i >= 0 ? left.splice(i, 1)[0] : null;
    return {
      key: t.mint, ticker: t.symbol, name: t.company, logoSymbol: null, icon: t.icon || null, preIpo: true, earnings: null,
      spot: { mint: t.mint, symbol: t.symbol, price: orNull(t.price), change: frac(t.change24h), volume: num(t.volume24h), liquidity: num(t.liquidity), href: spotHref(t.mint) },
      perp: m ? perpSide(m) : null, lead: "spot",
    };
  });
  for (const m of left) out.push({ key: m.symbol, ticker: m.symbol, name: m.name || m.symbol, logoSymbol: m.symbol, icon: null, preIpo: true, earnings: null, spot: null, perp: perpSide(m), lead: "perp" });
  return out;
}

/** What the card shows and opens: the side it leads with. */
export function lead(c: StockCard): { price: number | null; change: number | null; volume: number; href: string } {
  const s = c.lead === "spot" && c.spot ? c.spot : c.perp || c.spot!;
  return { price: s.price, change: s.change, volume: s.volume, href: s.href };
}

/** a tokenized share from the chain's catalog (features/stocks/model/catalog.ts): its day's change is already a fraction */
export interface CatalogIn { dayReference?:DayReference; mint: string; symbol: string; ticker: string; company: string; sector: string; icon?: string | null; price?: number | null; change24h?: number | null; volume24h?: number | null; liquidity?: number | null }
const GROUP_OF: Record<string, string> = { Health: "Health & consumer", Consumer: "Health & consumer", "Index funds": "Indexes & bonds", "Bond funds": "Indexes & bonds" };
/**
 * The listed companies' groups, with every share a wallet can buy now put in: a listed company that had no share
 * gets the catalog's, and a company with a pool but no perp gets a card of its own in its sector (the deepest
 * pool first within what was added). Nothing listed is moved or renamed.
 */
export function withShares(groups: { name: string; cards: StockCard[] }[], shares: CatalogIn[]): { name: string; cards: StockCard[] }[] {
  const side = (c: CatalogIn): SpotSide => ({ dayReference:c.dayReference, mint: c.mint, symbol: c.symbol, price: orNull(c.price), change: orNull(c.change24h), volume: num(c.volume24h), liquidity: num(c.liquidity), href: spotHref(c.mint) });
  const by = new Map(shares.map((c) => [c.ticker.toUpperCase(), c]));
  const used = new Set<string>(), mints = new Set<string>();
  const out = groups.map((g) => ({ name: g.name, cards: g.cards.map((card) => {
    if (card.spot) mints.add(card.spot.mint);
    const c = by.get(card.ticker.toUpperCase());
    if (!c) return card;
    used.add(c.ticker.toUpperCase());
    if (card.spot?.mint === c.mint) return {...card, spot:{...card.spot, change:card.spot.change ?? c.change24h ?? null, dayReference:c.dayReference}};
    return card.spot ? card : { ...card, spot: side(c), lead: card.preIpo ? card.lead : "spot" as const };
  }) }));
  for (const c of shares) {
    if (used.has(c.ticker.toUpperCase()) || mints.has(c.mint)) continue;
    const name = GROUP_OF[c.sector] || c.sector;
    let g = out.find((x) => x.name === name);
    if (!g) { g = { name, cards: [] }; out.push(g); }
    g.cards.push({ key: c.mint, ticker: c.ticker, name: c.company, logoSymbol: null, icon: c.icon || null, preIpo: false, earnings: null, spot: side(c), perp: null, lead: "spot" });
  }
  return out;
}
