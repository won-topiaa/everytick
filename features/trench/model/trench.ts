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

type RawRecord = Record<string, unknown>;

function asRec(v: unknown): RawRecord {
  return v && typeof v === "object" ? (v as RawRecord) : {};
}
function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function posOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}
function boolOrNull(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}
function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** Floor a token quantity to its exact on-chain decimal precision so 100% sells never exceed balance. */
export function floorTokenAmount(amount: number, decimals: number): number {
  if (!(amount > 0) || !Number.isFinite(amount)) return 0;
  const d = Math.max(0, Math.min(9, Math.floor(decimals)));
  const factor = 10 ** Math.min(d, 6);
  return Math.floor(amount * factor) / factor;
}

/**
 * Strict external URL sanitizer: allows ONLY https:// public web URLs.
 * Blocks javascript:, data:, http:, embedded credentials, and localhost/private IP SSRF targets.
 */
export function safeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:") return null;
    if (u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    if (
      !host ||
      !host.includes(".") ||
      host === "localhost" ||
      host.endsWith(".local") ||
      /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
    ) {
      return null;
    }
    return u.href;
  } catch {
    return null;
  }
}

/** Sanitize decimal input string: digits only with at most one decimal point. */
export function sanitizeDecimalInput(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, "");
  const dot = cleaned.indexOf(".");
  if (dot < 0) return cleaned;
  return cleaned.slice(0, dot + 1) + cleaned.slice(dot + 1).replace(/\./g, "");
}

export function normalizePulseToken(raw: unknown, fallbackStage: "new" | "stretch" | "migrated" | "live" = "live"): TrenchAsset {
  const t = asRec(raw);
  const mint = String(t.mint || "");
  const price = posOrNull(t.price);
  const c5 = numOrNull(t.change5m);
  const c1 = numOrNull(t.change1h);
  const c24 = numOrNull(t.change24h);
  const curveObj = asRec(t.curve);
  const curveRaw = numOrNull(t.curve) ?? numOrNull(curveObj.pct);
  const stage: TrenchAsset["stage"] =
    t.stage === "new" || t.stage === "stretch" || t.stage === "migrated" || t.stage === "live"
      ? t.stage
      : fallbackStage;
  const socialsRaw = asRec(t.socials);
  const safeTw = safeExternalUrl(socialsRaw.twitter);
  const safeTg = safeExternalUrl(socialsRaw.telegram);
  const safeWeb = safeExternalUrl(socialsRaw.website);
  const socials: TrenchAsset["socials"] = {
    ...(safeTw ? { twitter: safeTw } : {}),
    ...(safeTg ? { telegram: safeTg } : {}),
    ...(safeWeb ? { website: safeWeb } : {}),
  };
  const sym = String(t.symbol || mint.slice(0, 4) || "TOKEN");
  const name = String(t.name || t.symbol || "");
  const decimals = numOrNull(t.decimals) ?? 6;
  const program = strOrNull(t.program);
  const inferredClass: TrenchAsset["assetClass"] =
    program === "token-2022" && decimals === 9 && mint.startsWith("Pre")
      ? "preipo"
      : program === "token-2022" && decimals === 8 && (mint.startsWith("Xs") || /xstock/i.test(name) || sym.endsWith("x"))
        ? "stock"
        : "meme";

  return {
    mint,
    symbol: sym,
    name,
    icon: strOrNull(t.icon),
    decimals,
    assetClass: inferredClass,
    sector: null,
    issuer: null,
    launchpad: strOrNull(t.launchpad),
    createdAt: numOrNull(t.createdAt),
    price,
    mcap: posOrNull(t.mcap) ?? posOrNull(t.fdv),
    liquidity: posOrNull(t.liquidity),
    vol5m: Number(t.vol5m || 0),
    vol1h: Number(t.vol1h || 0),
    vol24h: Number(t.vol24h || 0),
    buyUsd1h: numOrNull(t.buyUsd1h),
    sellUsd1h: numOrNull(t.sellUsd1h),
    buys1h: Number(t.buys1h || 0),
    sells1h: Number(t.sells1h || 0),
    holders: numOrNull(t.holders),
    traders1h: Number(t.traders1h || 0),
    netBuyers5m: Number(t.netBuyers5m || 0),
    change5m: c5,
    change1h: c1,
    change24h: c24,
    devPct: numOrNull(t.dev_pct),
    top10Pct: numOrNull(t.top10_pct),
    devMints: numOrNull(t.devMints),
    devMigrations: numOrNull(t.devMigrations),
    mintRenounced: boolOrNull(t.mintRenounced),
    freezeRenounced: boolOrNull(t.freezeRenounced),
    organic: numOrNull(t.organic),
    verified: Boolean(t.verified),
    risk: Number(t.risk ?? 0),
    curvePct: curveRaw != null ? (curveRaw <= 1 ? curveRaw * 100 : curveRaw) : null,
    stage,
    socials,
    spark: realSpark(price, c24, c1, c5),
  };
}

export function normalizeStockToken(raw: unknown, xstockMap?: Record<string, unknown>): TrenchAsset {
  const c = asRec(raw);
  const ticker = String(c.ticker || c.symbol || "").replace(/x$/i, "");
  const xs = asRec(xstockMap?.[ticker] || xstockMap?.[String(c.symbol || "")]);
  const dayRef = asRec(c.dayReference);
  const refPx = posOrNull(dayRef.price);
  // /api/tokens/stocks dayReference.change is always a decimal ratio (e.g. -0.0489 = -4.89%)
  const refChRaw = numOrNull(dayRef.change);
  const refCh = refChRaw != null ? refChRaw * 100 : null;
  const price = posOrNull(c.price) ?? posOrNull(xs.price) ?? refPx;
  // Both /api/tokens/stocks company.change24h and dayReference.change are decimal fractions (catalog.ts:34); xs.change24h is already percent.
  const cCh24Raw = numOrNull(c.change24h);
  const cCh24 = cCh24Raw != null ? cCh24Raw * 100 : null;
  const ch24 = numOrNull(xs.change24h) ?? cCh24 ?? refCh;
  const ch1 = numOrNull(xs.change1h);
  const ch5 = numOrNull(xs.change5m);
  const mint = String(c.mint || "");
  const refSpark = Array.isArray(dayRef.spark) ? (dayRef.spark as unknown[]).filter((n): n is number => typeof n === "number" && Number.isFinite(n)) : [];

  return {
    mint,
    symbol: String(c.symbol || c.ticker || ""),
    name: String(c.company || c.name || c.symbol || ""),
    icon: (() => { const rawIcon = strOrNull(c.icon); return rawIcon && rawIcon.startsWith("/") ? rawIcon : mint ? `/api/tokens/icon/${mint}` : rawIcon; })(),
    decimals: numOrNull(c.decimals) ?? numOrNull(xs.decimals) ?? 8,
    assetClass: "stock",
    sector: strOrNull(c.sector) ?? "Equities",
    issuer: strOrNull(c.issuer) ?? "xStocks",
    launchpad: strOrNull(c.issuer) ?? "xStocks",
    createdAt: numOrNull(xs.createdAt),
    price,
    mcap: posOrNull(xs.mcap),
    liquidity: posOrNull(c.liquidity) ?? posOrNull(xs.liquidity),
    vol5m: Number(xs.vol5m || 0),
    vol1h: Number(xs.vol1h || 0),
    vol24h: Number(c.volume24h || xs.vol24h || 0),
    buyUsd1h: numOrNull(xs.buyUsd1h),
    sellUsd1h: numOrNull(xs.sellUsd1h),
    buys1h: Number(xs.buys1h || 0),
    sells1h: Number(xs.sells1h || 0),
    holders: numOrNull(xs.holders),
    traders1h: Number(xs.traders1h || 0),
    change5m: ch5,
    change1h: ch1,
    change24h: ch24,
    devPct: numOrNull(xs.dev_pct),
    top10Pct: numOrNull(xs.top10_pct),
    devMints: null,
    devMigrations: null,
    mintRenounced: boolOrNull(xs.mintRenounced),
    freezeRenounced: boolOrNull(xs.freezeRenounced),
    organic: numOrNull(xs.organic),
    verified: true,
    risk: 0,
    curvePct: null,
    stage: "live",
    socials: {},
    spark: refSpark.length >= 2 ? refSpark : realSpark(price, ch24, ch1, ch5),
  };
}

export function normalizePreIpoToken(raw: unknown): TrenchAsset {
  const p = asRec(raw);
  const mint = String(p.mint || "");
  const price = posOrNull(p.price);
  const ch24 = numOrNull(p.change24h);
  return {
    mint,
    symbol: String(p.symbol || ""),
    name: String(p.company || p.symbol || ""),
    icon: (() => { const rawIcon = strOrNull(p.icon); return rawIcon && rawIcon.startsWith("/") ? rawIcon : mint ? `/api/tokens/icon/${mint}` : rawIcon; })(),
    // PreStocks Token-2022 equities use 9 decimals on Solana mainnet
    decimals: numOrNull(p.decimals) ?? 9,
    assetClass: "preipo",
    sector: "Pre-IPO",
    issuer: "PreStocks",
    launchpad: "Pre-IPO",
    createdAt: null,
    price,
    mcap: posOrNull(p.mcap),
    liquidity: posOrNull(p.liquidity),
    vol5m: 0,
    vol1h: 0,
    vol24h: Number(p.volume24h || 0),
    buyUsd1h: null,
    sellUsd1h: null,
    buys1h: 0,
    sells1h: 0,
    holders: numOrNull(p.holders),
    traders1h: 0,
    change5m: null,
    change1h: null,
    change24h: ch24,
    devPct: null,
    top10Pct: null,
    devMints: null,
    devMigrations: null,
    mintRenounced: boolOrNull(p.mintRenounced),
    freezeRenounced: boolOrNull(p.freezeRenounced),
    organic: null,
    verified: true,
    risk: 0,
    curvePct: null,
    stage: "live",
    socials: {},
    spark: realSpark(price, ch24, null, null),
  };
}


const NON_MEME_SYMBOLS = new Set([
  // Major L1s, wrapped & bridged assets
  "SOL", "WSOL", "BTC", "WBTC", "CBBTC", "TBTC", "ZBTC", "LBTC", "ETH", "WETH", "STETH", "WSTETH",
  "ZEC", "XMR", "HYPE", "TRX", "NEAR", "WNEAR", "SUI", "WSUI", "APT", "AVAX", "WAVAX", "BNB", "WBNB",
  "MATIC", "POL", "ARB", "OP", "STRK", "ADA", "XRP", "WXRP", "LTC", "BCH", "DOT", "ATOM", "TON",
  "SEI", "TIA", "INJ", "XLM", "ALGO", "HBAR", "FIL", "ICP", "VET", "CRO", "KAS", "TAO", "FET",
  "RENDER", "RNDR", "QTC",
  // Stablecoins, RWA yield & commodities
  "USDC", "USDT", "USDG", "PYUSD", "USDS", "DAI", "FRAX", "TUSD", "BUSD", "EURC", "USDE", "SUSDE",
  "FDUSD", "USDY", "OUSG", "PAXG", "XAUT", "XAUT0", "KAG", "KAU", "CASH", "PRIME", "JUICED", "ONYC", "PST",
  // Solana LSTs & DeFi / DePIN / Infra protocols
  "JITOSOL", "MSOL", "BSOL", "INF", "JUPSOL", "DSOL", "HSOL", "STSOL", "SCNSOL", "COMPASS", "XSOL",
  "JUP", "JLP", "RAY", "ORCA", "JTO", "PYTH", "KMNO", "DRIFT", "TNSR", "HNT", "MOBILE", "IOT",
  "W", "ONDO", "WLFI", "LINK", "UNI", "AAVE", "MKR", "LDO", "PENDLE", "ENA", "EIGEN", "SNX",
  "CRV", "COMP", "SUSHI", "1INCH", "GRT", "IMX", "GALA", "SAND", "MANA", "AXS",
  "SANC", "ORE", "BP", "MPLX", "GEOD", "GRASS", "IO", "2Z", "CRED", "CARDS", "AUTO", "FRONTIER", "XO",
  // Tokenized equities, ETFs & securities tickers
  "SQQQ", "TQQQ", "UVXY", "SPY", "QQQ", "VOO", "IVV", "IWM", "DIA", "GLD", "SLV", "TLT",
  "NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "GOOGL", "GOOG", "META", "NFLX", "AMD", "INTC", "MU",
  "COIN", "MSTR", "PLTR", "HOOD", "CRCL", "SPCX", "ANT", "OPENAI", "SPACEX", "ANDURIL", "BRK.B",
]);

const NON_MEME_NAME_RE =
  /\b(xstock|prestocks|securities|proshares|ishares|vanguard|spdr|etf|wrapped|coinbase wrapped|wormhole|allbridge|liquid staked|staked sol|leveraged sol|jupiter perps|jupiter lend|treasury|t-bill|short qqq|ultra vix|ondo|tokenized|reinsurance|strategy token|tether gold|sanctum|metaplex|doublezero|geodnet|credible finance|collector crypt|world liberty|syrup|hastra|backpack|monero|quantus)\b/i;

const MEME_LAUNCHPAD_RE = /(pump|bonk|letsbonk|met-dbc|meteora|launchlab|moonshot|boop|believe|bags|stonkfun)/i;

/**
 * Returns true only for genuine Solana memecoins — strictly excluding tokenized stocks, Pre-IPO,
 * ETFs, stablecoins, lending/yield receipts, gold/RWA, wrapped/bridged L1s, LSTs, and DeFi/DePIN majors.
 */
export function isPureMemecoin(a: TrenchAsset, equityMints?: ReadonlySet<string>): boolean {
  if (!a.mint) return false;
  if (a.assetClass !== "meme") return false;
  if (equityMints?.has(a.mint)) return false;

  const sym = (a.symbol || "").trim();
  const symUp = sym.toUpperCase();
  const name = (a.name || "").trim();

  // Exclude protocol native tokens launched on their own bonding curve (e.g. Meteora MET)
  if (symUp === "MET" && /^meteora\b/i.test(name)) return false;

  // Genuine meme launchpad launches are always memecoins
  if (a.launchpad && MEME_LAUNCHPAD_RE.test(a.launchpad)) return true;

  if (NON_MEME_SYMBOLS.has(symUp)) return false;
  // Dollar/Euro stablecoins & lending receipts (USD1, JupUSD, hyUSD, USDGO, syrupUSDC, USD.infra, USDv, jlUSDC)
  if (/(?:USD|EURC|EURS)/i.test(sym)) return false;
  // Jupiter Lend receipts (jlWSOL, jlSOL, jlUSDC) & Syrup yield wrappers
  if (/^(?:jl|syrup)[A-Z]/i.test(sym)) return false;
  // Liquid/leveraged SOL derivatives (xSOL, jitoSOL, mSOL, bSOL, dSOL, bonkSOL)
  if (/^[a-z0-9]{1,8}SOL$/.test(sym)) return false;
  // Commodity gold tokens (XAUt0, XAUT)
  if (/^XAUT/i.test(sym)) return false;
  // xStocks tokenized equities (NVDAx, TSLAx, SPYx, BRK.Bx, SPCXx, CRCLx)
  if (/^[A-Z0-9.]{2,6}x$/.test(sym)) return false;
  if (NON_MEME_NAME_RE.test(name)) return false;
  return true;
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

  const equityMints = new Set<string>();
  for (const st of opts.stocks) if (st.mint) equityMints.add(st.mint);
  for (const pr of opts.preipo) if (pr.mint) equityMints.add(pr.mint);

  let pool: TrenchAsset[];
  if (opts.category === "memes") pool = dedup(opts.memes).filter((a) => isPureMemecoin(a, equityMints));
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
