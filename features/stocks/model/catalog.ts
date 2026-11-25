/**
 * The catalog of tokenized shares on Solana, grouped the way a trader looks for them. Pure: sectors by rule where
 * the rule is certain (the perps' map, what a fund's name says it is), by Scout's label where it is not, and only
 * a label from this list is ever kept.
 */
import type { DayReference } from "./references.ts";
import { SECTORS } from "../../markets/model/sectors.ts";

export const CATALOG_SECTORS = ["AI & Semis", "Big Tech", "Crypto equities", "Finance", "Health", "Energy & materials", "Consumer", "Industrials", "Communication", "Real estate", "Index funds", "Bond funds", "Commodity funds", "Other"] as const;
export type Sector = (typeof CATALOG_SECTORS)[number];

const PERP_MAP: Record<string, Sector> = {};
for (const [name, list] of Object.entries(SECTORS)) for (const t of list) {
  PERP_MAP[t] = name === "Health & consumer" ? "Health" : name === "Indexes & bonds" ? (t === "TLT" ? "Bond funds" : "Index funds") : (CATALOG_SECTORS as readonly string[]).includes(name) ? name as Sector : "Other";
}

const FUND = /\b(ETF|Fund|Trust|iShares|SPDR|Vanguard|Invesco|ProShares|Direxion|Global X|ARK|Select Sector)\b/i;
const BONDS = /\b(Treasury|Bond|Income|T-Bill|Duration|Aggregate|Corporate|High Yield|Muni)\b/i;
const COMMODITY = /\b(Gold|Silver|Oil|Commodit|Copper|Uranium|Natural Gas|Platinum|Palladium|Bitcoin|Ether)\b/i;

/** the sector a share is certainly in by rule, or null when it takes a judgement */
export function ruleSector(ticker: string, company: string): Sector | null {
  if (PERP_MAP[ticker]) return PERP_MAP[ticker];
  if (FUND.test(company)) return BONDS.test(company) ? "Bond funds" : COMMODITY.test(company) ? "Commodity funds" : "Index funds";
  return null;
}

/** Scout's labels held to the list: unknown labels and unknown tickers are dropped, never guessed */
export function keepLabels(raw: unknown, asked: string[]): Record<string, Sector> {
  const out: Record<string, Sector> = {};
  if (!raw || typeof raw !== "object") return out;
  const ok = new Set(asked);
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const t = k.toUpperCase();
    if (ok.has(t) && typeof v === "string" && (CATALOG_SECTORS as readonly string[]).includes(v)) out[t] = v as Sector;
  }
  return out;
}

export interface CatalogRow { dayReference?: DayReference; mint: string; symbol: string; ticker: string; company: string; issuer: string; sector: Sector; decimals: number; multiplier: number; paused: boolean;
  price: number | null; change24h: number | null; liquidity: number | null; volume24h: number | null; icon: string | null }

/** one row per company: the share with the deepest pool first, the other issuer's share kept as an alternative */
export function byCompany(rows: CatalogRow[]): (CatalogRow & { alt: CatalogRow[] })[] {
  const groups = new Map<string, CatalogRow[]>();
  for (const r of rows) groups.set(r.ticker, [...(groups.get(r.ticker) || []), r]);
  return [...groups.values()].map((shares) => {
    const [primary, ...alt] = shares.sort((a, b) => (b.liquidity || 0) - (a.liquidity || 0));
    const alternateRef = primary.change24h == null && !primary.dayReference
      ? alt.find(share => share.dayReference)?.dayReference
      : undefined;
    return { ...primary, dayReference: primary.dayReference ?? alternateRef, alt };
  }).sort((a, b) => (b.volume24h || 0) - (a.volume24h || 0) || (b.liquidity || 0) - (a.liquidity || 0));
}

/**
 * The shares a wallet can buy now: the ones with money in a pool and not paused. The deepest first, because
 * depth is what decides the price a buyer gets; a thin pool is listed with its depth beside it, not hidden.
 */
export function tradable<T extends Pick<CatalogRow, "liquidity" | "paused">>(companies: T[]): T[] {
  return companies.filter((c) => (c.liquidity || 0) > 0 && !c.paused).sort((a, b) => (b.liquidity || 0) - (a.liquidity || 0));
}
