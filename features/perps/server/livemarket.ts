import "server-only";
import { isLegacyPreIpo } from "../../markets/model/preipo.ts";
/**
 * A perp market as the site lists it, and how the venue's own description of one is read into that: its class
 * (crypto, stock, commodity, FX, pre-IPO), hours, session, next earnings date, tick, fees. Also the candle
 * timeframes the site offers and where the venue's API is. No state: features/perps/server/live.ts holds the
 * markets; this only says what one is. Moved from live.ts as written.
 */
export const INTERVALS: { sec: number; tf: string | null; label: string }[] = [
  { sec: 1, tf: "1s", label: "1s" },
  { sec: 15, tf: null, label: "15s" },
  { sec: 60, tf: "1m", label: "1m" },
  { sec: 300, tf: "5m", label: "5m" },
  { sec: 900, tf: "15m", label: "15m" },
  { sec: 3600, tf: "1h", label: "1H" },
  { sec: 14400, tf: "4h", label: "4H" },
  { sec: 86400, tf: "1d", label: "1D" },
];

export type Category = "Crypto" | "Stocks" | "Indices" | "Commodities" | "FX" | "Pre-IPO" | "Legacy";

export interface MarketRow {
  symbol: string;
  name: string;
  logo: string | null;
  tags: string[];
  category: Category;
  postOnly: boolean;
  isolatedOnly?: boolean;
  hours: string | null;
  session: string | null;
  earnings: string | null;
  circulatingSupply?: number | null;
  maxLeverage: number;
  baseLotsDecimals: number;
  /** Phoenix market index: the key of a position inside an on-chain trader account */
  assetId: number;
  /** the market's account on chain, which holds its order book (features/perps/server/traderchain.ts reads it) */
  marketPubkey?: string | null;
  takerFee: number;
  makerFee: number;
  maintenanceBps: number;
  fundingInterval: number;
  fundingStart: number;
  mark: number | null;
  oracle: number | null;
  mid: number | null;
  prev: number | null;
  change: number | null;
  volume: number | null;
  openInterest: number | null;
  funding: number | null;
  dp: number;
  tick: number;
}



export function api() {
  const u = process.env.DATA_API_URL?.replace(/\/$/, "");
  if (!u) throw new Error("DATA_API_URL is not set");
  return u;
}
export function wsUrl() {
  if (process.env.DATA_WS_URL) return process.env.DATA_WS_URL;
  return api().replace(/^http/, "ws") + "/v1/ws";
}
export function num(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
}
export function tickOfMarket(raw: any): { dp: number; tick: number } {
  const tickSize = Number(raw?.tickSize);
  const base = Number(raw?.baseLotsDecimals);
  if (!(tickSize > 0) || !Number.isFinite(base)) return { dp: 2, tick: 0.01 };
  const usd = Math.pow(10, base) / 1e6 * tickSize;
  if (!(usd > 0) || !Number.isFinite(usd)) return { dp: 2, tick: 0.01 };
  const dp = Math.max(0, Math.min(8, Math.round(-Math.log10(usd))));
  return { dp, tick: usd };
}
export function unix(v: unknown): number | null {
  if (typeof v === "string" && v.includes("T")) {
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }
  const n = num(v);
  if (n == null) return null;
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

export function categoryOf(raw: any): Category {
  const meta = raw.metadata || {};
  const classes: string[] = meta.classifications || [];
  const desc = String(meta.description || "");
  const symbol = String(raw.symbol || "");
  if (isLegacyPreIpo(symbol)) return "Legacy";
  if (classes.includes("pre-ipo") || /pre-ipo/i.test(desc)) return "Pre-IPO";
  const asset = String(meta.assetClass || "");
  if (asset === "crypto") return "Crypto";
  if (asset === "commodities") return "Commodities";
  if (asset === "equities") return "Stocks";
  if (asset === "fx" || asset === "forex" || ["EURUSD", "GBPUSD", "USDJPY"].includes(symbol)) return "FX";
  return "Crypto";
}

export function hoursOf(meta: any): string | null {
  const id = meta?.calendar?.id;
  if (id === "us_equities_extended") return "Extended hours";
  if (id === "cme_commodities") return "Session hours";
  return null;
}

export function earningsOf(meta: any): string | null {
  const rows = Array.isArray(meta?.earningsDatesV2) ? meta.earningsDatesV2 : [];
  const now = Date.now();
  let best: number | null = null;
  for (const row of rows) {
    const t = Date.parse(String(row?.date || ""));
    if (!Number.isFinite(t) || t < now - 86_400_000) continue;
    if (best == null || t < best) best = t;
  }
  if (best == null || best - now > 45 * 86_400_000) return null;
  return "Earnings " + new Date(best).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export function sessionOf(status: unknown): string | null {
  const value = String(status || "");
  if (value === "afterHours") return "After hours";
  if (value === "preMarket" || value === "premarket") return "Pre-market";
  if (value === "closed" || value === "halted" || value === "halt") return "Closed";
  return null;
}

export function listed(raw: any): MarketRow | null {
  const status = String(raw?.marketStatus || "");
  if (!raw?.symbol || status === "closed" || status === "delisted" || status === "inactive" || !status) return null;
  const tags: string[] = raw.metadata?.classifications || [];
  const category = categoryOf(raw);
  const tiers = raw.leverageTiers || [];
  const activeTiers = tiers.filter((t: any) => t?.maxSizeBaseLots == null || Number(t.maxSizeBaseLots) > 0);
  const maxLeverage = (activeTiers.length ? activeTiers : tiers).reduce((m: number, t: any) => Math.max(m, Number(t.maxLeverage) || 0), 0);
  const meta = raw.metadata || {};
  return {
    symbol: raw.symbol,
    name: meta.name || raw.symbol,
    logo: meta.logoUri || null,
    tags: category === "Legacy" ? tags.filter((tag) => tag !== "pre-ipo") : tags,
    category,
    postOnly: status === "postOnly",
    isolatedOnly: Boolean(raw.isolatedOnly),
    hours: hoursOf(meta),
    session: null,
    earnings: earningsOf(meta),
    circulatingSupply: Number(meta.circulatingSupply) > 0 ? Number(meta.circulatingSupply) : null,
    maxLeverage: maxLeverage || 1,
    baseLotsDecimals: Number(raw.baseLotsDecimals) || 0,
    assetId: Number.isFinite(Number(raw.assetId)) ? Number(raw.assetId) : -1,
    marketPubkey: typeof raw.marketPubkey === "string" ? raw.marketPubkey : null,
    takerFee: Number(raw.takerFee) || 0,
    makerFee: Number(raw.makerFee) || 0,
    maintenanceBps: Number(raw.riskFactors?.maintenanceBps ?? raw.riskFactors?.maintenance) || 0,
    fundingInterval: Number(raw.fundingIntervalSeconds) || 3600,
    fundingStart: Number(raw.statsSnapshot?.fundingStartIntervalTimestamp) || 0,
    mark: null, oracle: null, mid: null, prev: null, change: null, volume: null, openInterest: null, funding: null,
    ...tickOfMarket(raw),
  };
}
