/**
 * Pure data model & formatting primitives for Everytick's Click × Ripr × GMGN
 * Memecoin + Tokenized Stocks & Pre-IPO Trench Terminal.
 *
 * 100% REAL ON-CHAIN DATA ONLY:
 *   - /api/tokens/pulse     -> Newly created / About to graduate / Graduated (Yellowstone Geyser)
 *   - /api/tokens/trending  -> Trending & top-traded Solana spot tokens (real 1h buy/sell USD, txns, wallets)
 *   - /api/tokens/stocks    -> 1,705 tokenized stocks (169 tradable across 14 sectors, xStocks / Backed)
 *   - /api/tokens/xstocks   -> Enriched live on-chain telemetry for major xStocks (NVDAx, TSLAx, etc.)
 *   - /api/tokens/preipo    -> 13 live Pre-IPO equities (OPENAI, SPACEX, ANDURIL, NEURALINK, KALSHI, ...)
 *   - /api/tokens/liquidity -> Live Yellowstone Geyser DEX pool events (Meteora DLMM, PumpSwap, Raydium, Orca)
 */

export type TrenchTab = "trenches" | "explore" | "stocks" | "wallets" | "callouts" | "portfolio";
export type ExploreCategory = "all" | "memes" | "stocks" | "preipo" | "ai" | "tech" | "watchlist";
export type PresetKey = "P1" | "P2" | "P3";

export interface ExecPreset {
  key: PresetKey;
  slippageBps: number;
  priority: "normal" | "fast" | "turbo";
  solAmount: number;
  usdAmount: number;
}

export const DEFAULT_PRESETS: Record<PresetKey, ExecPreset> = {
  P1: { key: "P1", slippageBps: 150, priority: "fast", solAmount: 0.1, usdAmount: 25 },
  P2: { key: "P2", slippageBps: 500, priority: "fast", solAmount: 0.5, usdAmount: 100 },
  P3: { key: "P3", slippageBps: 1500, priority: "turbo", solAmount: 1.0, usdAmount: 500 },
};

export interface TrenchAsset {
  mint: string;
  symbol: string;
  name: string;
  icon: string | null;
  decimals: number;
  assetClass: "meme" | "stock" | "preipo";
  sector: string | null;
  issuer: string | null;
  launchpad: string | null;
  createdAt: number | null;
  price: number | null;
  mcap: number | null;
  liquidity: number | null;
  vol5m: number;
  vol1h: number;
  vol24h: number;
  buyUsd1h: number | null;
  sellUsd1h: number | null;
  buys1h: number;
  sells1h: number;
  holders: number | null;
  traders1h: number;
  netBuyers5m?: number;
  change5m: number | null;
  change1h: number | null;
  change24h: number | null;
  devPct: number | null;
  top10Pct: number | null;
  devMints: number | null;
  devMigrations: number | null;
  mintRenounced: boolean | null;
  freezeRenounced: boolean | null;
  organic: number | null;
  verified: boolean;
  risk: number;
  curvePct: number | null;
  stage: "new" | "stretch" | "migrated" | "live";
  socials: { twitter?: string; telegram?: string; website?: string };
  spark?: number[];
}

export interface LiquidityEvent {
  seq: number;
  at: number;
  sig: string;
  kind: string;
  dex: string;
  mint: string;
  symbol: string;
  usd: number;
  poolUsd: number;
}

/**
 * The scale a token chart opens on. A share is read by its price per share ($149), not by the value of every token
 * minted ($79M, which is not the company's market cap): owner, 3 Dec 2026, "stocks open on Price". Memes and
 * Pre-IPO keep MCap. The MCap/Price switch on the chart still changes it.
 */
export function chartScale(a: Pick<TrenchAsset, "assetClass">): "mcap" | "price" {
  return a.assetClass === "stock" ? "price" : "mcap";
}

export function shortCa(mint: string): string {
  if (!mint || mint.length <= 10) return mint || "";
  return mint.slice(0, 4) + ".." + mint.slice(-3);
}

export function compactUsd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n <= 0) return "—";
  if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return "$" + (n / 1e3).toFixed(n >= 1e5 ? 1 : 2) + "K";
  if (n >= 1) return "$" + n.toFixed(2);
  return "$" + n.toFixed(3);
}

export function compactNum(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return Math.round(n).toString();
}

export function ageShort(ts: number | null | undefined, now = Date.now()): string {
  if (!ts || !Number.isFinite(ts)) return "—";
  const ms = Math.max(0, now - ts);
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  if (m < 60) return m + "m";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "h";
  const d = Math.floor(h / 24);
  if (d < 30) return d + "d";
  const mo = Math.floor(d / 30);
  if (mo < 12) return mo + "mo";
  return Math.floor(d / 365) + "y";
}

/** Click.trade exact Market Cap color tier: <$30K cyan (#71c3fa), $30K-$1M gold (#ffaf22), >=$1M green (#59ff9b) */
export function mcTierClass(mc: number | null | undefined): "mc-lo" | "mc-mid" | "mc-hi" {
  if (!mc || mc < 30_000) return "mc-lo";
  if (mc < 1_000_000) return "mc-mid";
  return "mc-hi";
}

/** Subscript zero-compressed price formatter matching Click & GMGN (e.g. $0.0₄83) */
export function formatSpotPrice(p: number | null | undefined): string {
  if (p == null || !Number.isFinite(p) || p <= 0) return "—";
  if (p >= 1000) return "$" + p.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (p >= 1) return "$" + p.toFixed(2);
  if (p >= 0.01) return "$" + p.toFixed(4);
  if (p >= 0.0001) return "$" + p.toFixed(6);
  const s = p.toFixed(12).replace(/0+$/, "");
  const m = /^0\.(0+)(\d{1,4})/.exec(s);
  if (!m) return "$" + p.toPrecision(3);
  const zeros = m[1].length;
  const subDigits = String(zeros)
    .split("")
    .map((d) => String.fromCharCode(0x2080 + Number(d)))
    .join("");
  return "$0.0" + subDigits + m[2];
}

function realSpark(price: number | null, c24: number | null, c1: number | null, c5: number | null): number[] | undefined {
  if (!(price && price > 0)) return undefined;
  const pts: number[] = [];
  if (c24 != null && Number.isFinite(c24) && c24 > -99) pts.push(price / (1 + c24 / 100));
  if (c1 != null && Number.isFinite(c1) && c1 > -99) pts.push(price / (1 + c1 / 100));
  if (c5 != null && Number.isFinite(c5) && c5 > -99) pts.push(price / (1 + c5 / 100));
  pts.push(price);
  return pts.length >= 2 ? pts : undefined;
}

export function launchpadShort(lp: string | null | undefined): string {
  if (!lp) return "DEX";
  const k = lp.toLowerCase();
  if (k.includes("pump.fun") || k === "pump") return "Pump";
  if (k.includes("pumpswap")) return "PumpSwap";
  if (k.includes("met-dbc") || k.includes("meteora")) return "Meteora";
  if (k.includes("raydium")) return "Raydium";
  if (k.includes("bonk")) return "Bonk";
  if (k.includes("bags")) return "Bags";
  if (k.includes("believe")) return "Believe";
  if (k.includes("moon")) return "Moon";
  if (k.includes("stonk")) return "Stonk";
  return lp.slice(0, 8);
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function normalizePulseToken(t: any, fallbackStage: "new" | "stretch" | "migrated" | "live" = "live"): TrenchAsset {
  const price = typeof t.price === "number" && t.price > 0 ? t.price : null;
  const c5 = typeof t.change5m === "number" ? t.change5m : null;
  const c1 = typeof t.change1h === "number" ? t.change1h : null;
  const c24 = typeof t.change24h === "number" ? t.change24h : null;
  const curveRaw = typeof t.curve === "number" ? t.curve : typeof t.curve?.pct === "number" ? t.curve.pct : null;
  const stage: TrenchAsset["stage"] =
    t.stage === "new" || t.stage === "stretch" || t.stage === "migrated" || t.stage === "live"
      ? t.stage
      : fallbackStage;

  return {
    mint: String(t.mint || ""),
    symbol: String(t.symbol || t.mint?.slice(0, 4) || "TOKEN"),
    name: String(t.name || t.symbol || ""),
    icon: t.icon || null,
    decimals: Number(t.decimals ?? 6),
    assetClass: "meme",
    sector: null,
    issuer: null,
    launchpad: t.launchpad ? String(t.launchpad) : null,
    createdAt: typeof t.createdAt === "number" ? t.createdAt : null,
    price,
    mcap: typeof t.mcap === "number" && t.mcap > 0 ? t.mcap : typeof t.fdv === "number" && t.fdv > 0 ? t.fdv : null,
    liquidity: typeof t.liquidity === "number" && t.liquidity > 0 ? t.liquidity : null,
    vol5m: Number(t.vol5m || 0),
    vol1h: Number(t.vol1h || 0),
    vol24h: Number(t.vol24h || 0),
    buyUsd1h: typeof t.buyUsd1h === "number" ? t.buyUsd1h : null,
    sellUsd1h: typeof t.sellUsd1h === "number" ? t.sellUsd1h : null,
    buys1h: Number(t.buys1h || 0),
    sells1h: Number(t.sells1h || 0),
    holders: typeof t.holders === "number" ? t.holders : null,
    traders1h: Number(t.traders1h || 0),
    netBuyers5m: Number(t.netBuyers5m || 0),
    change5m: c5,
    change1h: c1,
    change24h: c24,
    devPct: typeof t.dev_pct === "number" ? t.dev_pct : null,
    top10Pct: typeof t.top10_pct === "number" ? t.top10_pct : null,
    devMints: typeof t.devMints === "number" ? t.devMints : null,
    devMigrations: typeof t.devMigrations === "number" ? t.devMigrations : null,
    mintRenounced: typeof t.mintRenounced === "boolean" ? t.mintRenounced : null,
    freezeRenounced: typeof t.freezeRenounced === "boolean" ? t.freezeRenounced : null,
    organic: typeof t.organic === "number" ? t.organic : null,
    verified: Boolean(t.verified),
    risk: Number(t.risk ?? 0),
    curvePct: curveRaw != null ? (curveRaw <= 1 ? curveRaw * 100 : curveRaw) : null,
    stage,
    socials: t.socials && typeof t.socials === "object" ? t.socials : {},
    spark: realSpark(price, c24, c1, c5),
  };
}

export function normalizeStockToken(c: any, xstockMap?: Record<string, any>): TrenchAsset {
  const ticker = String(c.ticker || c.symbol || "").replace(/x$/i, "");
  const xs = xstockMap?.[ticker] || xstockMap?.[String(c.symbol || "")];
  const refPx = typeof c.dayReference?.price === "number" && c.dayReference.price > 0 ? c.dayReference.price : null;
  const refCh = typeof c.dayReference?.change === "number" ? (Math.abs(c.dayReference.change) < 1.5 ? c.dayReference.change * 100 : c.dayReference.change) : null;
  const price = typeof c.price === "number" && c.price > 0 ? c.price : typeof xs?.price === "number" && xs.price > 0 ? xs.price : refPx;
  const rawCh24 = typeof c.change24h === "number" ? (Math.abs(c.change24h) < 1.5 ? c.change24h * 100 : c.change24h) : refCh;
  const ch24 = typeof xs?.change24h === "number" ? xs.change24h : rawCh24;
  const ch1 = typeof xs?.change1h === "number" ? xs.change1h : null;
  const ch5 = typeof xs?.change5m === "number" ? xs.change5m : null;

  return {
    mint: String(c.mint || ""),
    symbol: String(c.symbol || c.ticker || ""),
    name: String(c.company || c.name || c.symbol || ""),
    icon: c.icon || (c.mint ? `/api/tokens/icon/${c.mint}` : null),
    decimals: Number(c.decimals ?? 8),
    assetClass: "stock",
    sector: c.sector ? String(c.sector) : "Equities",
    issuer: c.issuer ? String(c.issuer) : "xStocks",
    launchpad: c.issuer ? String(c.issuer) : "xStocks",
    createdAt: typeof xs?.createdAt === "number" ? xs.createdAt : null,
    price,
    mcap: typeof xs?.mcap === "number" && xs.mcap > 0 ? xs.mcap : null,
    liquidity: typeof c.liquidity === "number" && c.liquidity > 0 ? c.liquidity : typeof xs?.liquidity === "number" ? xs.liquidity : null,
    vol5m: Number(xs?.vol5m || 0),
    vol1h: Number(xs?.vol1h || 0),
    vol24h: Number(c.volume24h || xs?.vol24h || 0),
    buyUsd1h: typeof xs?.buyUsd1h === "number" ? xs.buyUsd1h : null,
    sellUsd1h: typeof xs?.sellUsd1h === "number" ? xs.sellUsd1h : null,
    buys1h: Number(xs?.buys1h || 0),
    sells1h: Number(xs?.sells1h || 0),
    holders: typeof xs?.holders === "number" ? xs.holders : null,
    traders1h: Number(xs?.traders1h || 0),
    change5m: ch5,
    change1h: ch1,
    change24h: ch24,
    devPct: typeof xs?.dev_pct === "number" ? xs.dev_pct : null,
    top10Pct: typeof xs?.top10_pct === "number" ? xs.top10_pct : null,
    devMints: null,
    devMigrations: null,
    mintRenounced: true,
    freezeRenounced: null,
    organic: typeof xs?.organic === "number" ? xs.organic : null,
    verified: true,
    risk: 0,
    curvePct: null,
    stage: "live",
    socials: {},
    spark: Array.isArray(c.dayReference?.spark) && c.dayReference.spark.length >= 2 ? c.dayReference.spark : realSpark(price, ch24, ch1, ch5),
  };
}

export function normalizePreIpoToken(p: any): TrenchAsset {
  const price = typeof p.price === "number" && p.price > 0 ? p.price : null;
  const ch24 = typeof p.change24h === "number" ? p.change24h : null;
  return {
    mint: String(p.mint || ""),
    symbol: String(p.symbol || ""),
    name: String(p.company || p.symbol || ""),
    icon: p.icon || (p.mint ? `/api/tokens/icon/${p.mint}` : null),
    decimals: 6,
    assetClass: "preipo",
    sector: "Pre-IPO",
    issuer: "PreStocks",
    launchpad: "Pre-IPO",
    createdAt: null,
    price,
    mcap: typeof p.mcap === "number" && p.mcap > 0 ? p.mcap : null,
    liquidity: typeof p.liquidity === "number" && p.liquidity > 0 ? p.liquidity : null,
    vol5m: 0,
    vol1h: 0,
    vol24h: Number(p.volume24h || 0),
    buyUsd1h: null,
    sellUsd1h: null,
    buys1h: 0,
    sells1h: 0,
    holders: typeof p.holders === "number" ? p.holders : null,
    traders1h: 0,
    change5m: null,
    change1h: null,
    change24h: ch24,
    devPct: null,
    top10Pct: null,
    devMints: null,
    devMigrations: null,
    mintRenounced: true,
    freezeRenounced: null,
    organic: null,
    verified: true,
    risk: 0,
    curvePct: null,
    stage: "live",
    socials: {},
    spark: realSpark(price, ch24, null, null),
  };
}

export function filterExploreAssets(opts: {
  memes: TrenchAsset[];
  stocks: TrenchAsset[];
  preipo: TrenchAsset[];
  category: ExploreCategory;
  subFilter: "trending" | "volume" | "new" | "graduated";
  watchlist: Set<string>;
  query: string;
}): TrenchAsset[] {
  const q = opts.query.trim().toLowerCase();
  const seen = new Set<string>();
  const dedup = (arr: TrenchAsset[]) =>
    arr.filter((a) => {
      if (!a.mint || seen.has(a.mint)) return false;
      seen.add(a.mint);
      return true;
    });

  let pool: TrenchAsset[];
  if (opts.category === "memes") pool = dedup(opts.memes);
  else if (opts.category === "stocks") pool = dedup(opts.stocks);
  else if (opts.category === "preipo") pool = dedup(opts.preipo);
  else if (opts.category === "ai") pool = dedup([...opts.preipo, ...opts.stocks.filter((s) => (s.sector || "").toLowerCase().includes("ai"))]);
  else if (opts.category === "tech") pool = dedup(opts.stocks.filter((s) => (s.sector || "").toLowerCase().includes("tech") || (s.sector || "").toLowerCase().includes("crypto")));
  else if (opts.category === "watchlist") pool = dedup([...opts.preipo, ...opts.stocks, ...opts.memes]).filter((a) => opts.watchlist.has(a.mint));
  else pool = dedup([...opts.preipo, ...opts.stocks.slice(0, 40), ...opts.memes]);

  if (q) {
    pool = pool.filter(
      (a) =>
        a.symbol.toLowerCase().includes(q) ||
        a.name.toLowerCase().includes(q) ||
        a.mint.toLowerCase().includes(q) ||
        (a.sector || "").toLowerCase().includes(q),
    );
  }

  if (opts.subFilter === "new") {
    return pool.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }
  if (opts.subFilter === "graduated") {
    return pool
      .filter((a) => a.stage === "migrated" || a.assetClass !== "meme")
      .sort((a, b) => (b.vol24h || b.vol1h) - (a.vol24h || a.vol1h));
  }
  if (opts.subFilter === "volume") {
    return pool.slice().sort((a, b) => (b.vol24h || b.vol1h) - (a.vol24h || a.vol1h));
  }
  // Trending: prioritize active 1h/24h volume & holders
  return pool.slice().sort((a, b) => (b.vol1h * 8 + b.vol24h) - (a.vol1h * 8 + a.vol24h));
}
/* eslint-enable @typescript-eslint/no-explicit-any */
