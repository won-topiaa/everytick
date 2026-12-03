/**
 * CoinGecko Pro API (Onchain Pro + Market Pro) client for Solana token intelligence:
 *  1. Top Traders (realized/unrealized PnL whales per token for 1-click Track/Copy)
 *  2. Rug/Dump Guard (Top Holders concentration + Holders Chart growth + GT Safety Score details)
 *  3. Alpha Scanner (Pro Megafilter & New Pools with liquidity/MC/buy-ratio presets)
 *  4. Universal Solana Search & 100-Mint Batch Live USD Pricing (Wallet X-Ray)
 *  5. Whale Swap Tape ($1,000+ filtered pool trades)
 *  6. Market Context & Sector Narratives (AI / Solana Meme / DePIN / RWA + Trending)
 */

const CG_PRO_BASE = "https://pro-api.coingecko.com/api/v3";
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function cgProKey(): string {
  return (process.env.COINGECKO_PRO_API_KEY || "").trim();
}

export function hasCgPro(): boolean {
  return cgProKey().length > 0;
}

interface CacheEntry {
  at: number;
  ttl: number;
  val: unknown;
}

const g = globalThis as unknown as {
  __etCgCache?: Map<string, CacheEntry>;
  __etCgInflight?: Map<string, Promise<unknown>>;
  __etCgPoolCache?: Map<string, { at: number; pool: string | null }>;
};
const CACHE = (g.__etCgCache ??= new Map<string, CacheEntry>());
const INFLIGHT = (g.__etCgInflight ??= new Map<string, Promise<unknown>>());
const POOL_CACHE = (g.__etCgPoolCache ??= new Map<string, { at: number; pool: string | null }>());

function cacheGet<T>(key: string): T | undefined {
  const hit = CACHE.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at >= hit.ttl) {
    CACHE.delete(key);
    return undefined;
  }
  return hit.val as T;
}

function cacheSet(key: string, val: unknown, ttl: number) {
  if (CACHE.size >= 1200) {
    const oldest = CACHE.keys().next().value;
    if (oldest) CACHE.delete(oldest);
  }
  CACHE.set(key, { at: Date.now(), ttl, val });
}

export async function cgProJson<T>(
  path: string,
  ttlMs = 30_000,
  timeoutMs = 7000,
): Promise<T | null> {
  const key = cgProKey();
  if (!key) return null;
  const cached = cacheGet<T>(path);
  if (cached !== undefined) return cached;
  const running = INFLIGHT.get(path);
  if (running) return running as Promise<T | null>;

  const job = (async (): Promise<T | null> => {
    try {
      const r = await fetch(CG_PRO_BASE + path, {
        headers: { "x-cg-pro-api-key": key, accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!r.ok) {
        if (r.status === 404) cacheSet(path, null, Math.min(ttlMs, 60_000));
        return null;
      }
      const j = (await r.json()) as T;
      cacheSet(path, j, ttlMs);
      return j;
    } catch {
      return null;
    } finally {
      INFLIGHT.delete(path);
    }
  })();

  INFLIGHT.set(path, job);
  return job;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/* ---------------- 1. Top Traders ---------------- */
export interface CgTopTrader {
  address: string;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number | null;
  totalPnlUsd: number;
  buyUsd: number;
  sellUsd: number;
  buyCount: number;
  sellCount: number;
  avgBuyPrice: number | null;
  avgSellPrice: number | null;
  balance: number | null;
}

export function parseTopTraders(raw: unknown): CgTopTrader[] {
  const list = (raw as { data?: { attributes?: { traders?: Record<string, unknown>[] } } })?.data?.attributes?.traders;
  if (!Array.isArray(list)) return [];
  const out: CgTopTrader[] = [];
  for (const t of list) {
    const address = typeof t.address === "string" ? t.address : "";
    if (!MINT_RE.test(address)) continue;
    const realized = num(t.realized_pnl_usd) ?? 0;
    const unrealized = num(t.unrealized_pnl_usd);
    const total = realized + (unrealized ?? 0);
    out.push({
      address,
      realizedPnlUsd: realized,
      unrealizedPnlUsd: unrealized,
      totalPnlUsd: total,
      buyUsd: num(t.total_buy_usd) ?? 0,
      sellUsd: num(t.total_sell_usd) ?? 0,
      buyCount: Math.max(0, Math.round(num(t.total_buy_count) ?? 0)),
      sellCount: Math.max(0, Math.round(num(t.total_sell_count) ?? 0)),
      avgBuyPrice: num(t.average_buy_price_usd),
      avgSellPrice: num(t.average_sell_price_usd),
      balance: num(t.token_balance),
    });
  }
  return out.sort((a, b) => b.totalPnlUsd - a.totalPnlUsd);
}

export async function cgTopTraders(mint: string, limit = 15): Promise<CgTopTrader[]> {
  if (!MINT_RE.test(mint)) return [];
  const clamped = Math.max(5, Math.min(25, Math.round(limit)));
  const raw = await cgProJson(
    `/onchain/networks/solana/tokens/${mint}/top_traders?traders=${clamped}`,
    45_000,
  );
  return parseTopTraders(raw);
}

/* ---------------- 2. Rug/Dump Guard: Top Holders + Holders Chart + GT Score ---------------- */
export interface CgHolderRow {
  rank: number;
  address: string;
  label: string | null;
  pct: number;
  usd: number | null;
  amount: number | null;
}

export interface CgGtScoreDetails {
  pool: number | null;
  transaction: number | null;
  creation: number | null;
  info: number | null;
  holders: number | null;
}

export interface CgTokenSafety {
  gtScore: number | null;
  gtDetails: CgGtScoreDetails | null;
  top10Pct: number | null;
  topHolders: CgHolderRow[];
  holdersNow: number | null;
  holdersDelta1h: number | null;
  holdersDelta24h: number | null;
  holdersDelta7d: number | null;
  holdersTrend: [number, number][];
}

export function parseHoldersDelta(raw: unknown): {
  now: number | null;
  delta1h: number | null;
  delta24h: number | null;
  delta7d: number | null;
  trend: [number, number][];
} {
  const list = (raw as { data?: { attributes?: { token_holders_list?: [string, number][] } } })?.data?.attributes?.token_holders_list;
  if (!Array.isArray(list) || !list.length) {
    return { now: null, delta1h: null, delta24h: null, delta7d: null, trend: [] };
  }
  const pts: [number, number][] = [];
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const ts = Date.parse(String(row[0]));
    const cnt = num(row[1]);
    if (Number.isFinite(ts) && cnt !== null && cnt >= 0) pts.push([ts, Math.round(cnt)]);
  }
  pts.sort((a, b) => a[0] - b[0]);
  if (!pts.length) return { now: null, delta1h: null, delta24h: null, delta7d: null, trend: [] };
  const last = pts[pts.length - 1];
  const findAt = (agoMs: number): number | null => {
    const target = last[0] - agoMs;
    let best: [number, number] | null = null;
    for (const p of pts) {
      if (p[0] <= target + 30 * 60_000) best = p;
      else break;
    }
    return best && last[0] - best[0] >= agoMs * 0.45 ? last[1] - best[1] : null;
  };
  return {
    now: last[1],
    delta1h: findAt(3600_000),
    delta24h: findAt(24 * 3600_000),
    delta7d: pts.length >= 2 ? last[1] - pts[0][1] : null,
    trend: pts.slice(-24),
  };
}

export function parseTokenSafety(holdersRaw: unknown, chartRaw: unknown, infoRaw: unknown): CgTokenSafety {
  const hList = (holdersRaw as { data?: { attributes?: { holders?: Record<string, unknown>[] } } })?.data?.attributes?.holders;
  const topHolders: CgHolderRow[] = [];
  if (Array.isArray(hList)) {
    for (const h of hList.slice(0, 20)) {
      const address = typeof h.address === "string" ? h.address : "";
      if (!address) continue;
      topHolders.push({
        rank: Math.max(1, Math.round(num(h.rank) ?? topHolders.length + 1)),
        address,
        label: typeof h.label === "string" && h.label.trim() ? h.label.trim() : null,
        pct: num(h.percentage) ?? 0,
        usd: num(h.value),
        amount: num(h.amount),
      });
    }
  }
  const top10Pct = topHolders.length
    ? Math.round(topHolders.slice(0, 10).reduce((s, r) => s + r.pct, 0) * 10) / 10
    : null;

  const infoAttr = (infoRaw as { data?: { attributes?: Record<string, unknown> } })?.data?.attributes;
  const gtScoreRaw = num(infoAttr?.gt_score);
  const gtScore = gtScoreRaw !== null ? Math.round(gtScoreRaw) : null;
  const det = infoAttr?.gt_score_details as Record<string, unknown> | undefined;
  const gtDetails: CgGtScoreDetails | null = det
    ? {
        pool: num(det.pool) !== null ? Math.round(num(det.pool)!) : null,
        transaction: num(det.transaction) !== null ? Math.round(num(det.transaction)!) : null,
        creation: num(det.creation) !== null ? Math.round(num(det.creation)!) : null,
        info: num(det.info) !== null ? Math.round(num(det.info)!) : null,
        holders: num(det.holders) !== null ? Math.round(num(det.holders)!) : null,
      }
    : null;

  const hd = parseHoldersDelta(chartRaw);
  return {
    gtScore,
    gtDetails,
    top10Pct,
    topHolders,
    holdersNow: hd.now,
    holdersDelta1h: hd.delta1h,
    holdersDelta24h: hd.delta24h,
    holdersDelta7d: hd.delta7d,
    holdersTrend: hd.trend,
  };
}

export async function cgTokenSafety(mint: string): Promise<CgTokenSafety | null> {
  if (!MINT_RE.test(mint) || !hasCgPro()) return null;
  const [holdersRaw, chartRaw, infoRaw] = await Promise.all([
    cgProJson(`/onchain/networks/solana/tokens/${mint}/top_holders?holders=20`, 60_000),
    cgProJson(`/onchain/networks/solana/tokens/${mint}/holders_chart?days=7`, 90_000),
    cgProJson(`/onchain/networks/solana/tokens/${mint}/info`, 120_000),
  ]);
  if (!holdersRaw && !chartRaw && !infoRaw) return null;
  return parseTokenSafety(holdersRaw, chartRaw, infoRaw);
}

/* ---------------- 3 & 4a. Megafilter Alpha Scanner + Universal Pool Search ---------------- */
export type ScannerPreset = "smart" | "momentum" | "new_hot" | "volume" | "raydium_gems";

export interface CgPoolToken {
  mint: string;
  pool: string;
  symbol: string;
  name: string;
  decimals: number;
  iconUrl: string | null;
  dex: string;
  price: number | null;
  mcap: number | null;
  liquidity: number | null;
  vol5m: number;
  vol1h: number;
  vol24h: number;
  change5m: number | null;
  change1h: number | null;
  change24h: number | null;
  buys1h: number;
  sells1h: number;
  buyRatio1h: number | null;
  traders1h: number;
  createdAt: number | null;
}

const SKIP_BASES = new Set([
  "So11111111111111111111111111111111111111112",
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
]);

export function parsePoolList(raw: unknown): CgPoolToken[] {
  const root = raw as {
    data?: Array<{
      id?: string;
      attributes?: Record<string, unknown>;
      relationships?: {
        base_token?: { data?: { id?: string } };
        dex?: { data?: { id?: string } };
      };
    }>;
    included?: Array<{ id?: string; type?: string; attributes?: Record<string, unknown> }>;
  };
  if (!Array.isArray(root?.data)) return [];
  const tokenMeta = new Map<string, Record<string, unknown>>();
  for (const inc of root.included || []) {
    if (inc?.type === "token" && inc.id && inc.attributes) {
      tokenMeta.set(inc.id, inc.attributes);
    }
  }
  const seen = new Set<string>();
  const out: CgPoolToken[] = [];
  for (const row of root.data) {
    const attr = row?.attributes || {};
    const baseId = row?.relationships?.base_token?.data?.id || "";
    const mint = baseId.includes("_") ? baseId.split("_", 2)[1] : baseId;
    if (!MINT_RE.test(mint) || SKIP_BASES.has(mint) || seen.has(mint)) continue;
    seen.add(mint);
    const tmeta = tokenMeta.get(baseId);
    const pairName = typeof attr.name === "string" ? attr.name : "";
    const fallbackSym = pairName.split("/")[0]?.trim() || mint.slice(0, 5);
    const symbol = String(tmeta?.symbol || fallbackSym).slice(0, 24);
    const name = String(tmeta?.name || symbol).slice(0, 64);
    const imageUrl = typeof tmeta?.image_url === "string" && tmeta.image_url.startsWith("http") ? tmeta.image_url : null;
    const tx = (attr.transactions || {}) as Record<string, { buys?: number; sells?: number; unique_traders?: number }>;
    const h1 = tx.h1 || {};
    const buys1h = Math.max(0, Math.round(num(h1.buys) ?? 0));
    const sells1h = Math.max(0, Math.round(num(h1.sells) ?? 0));
    const tot1h = buys1h + sells1h;
    const chg = (attr.price_change_percentage || {}) as Record<string, unknown>;
    const vol = (attr.volume_usd || {}) as Record<string, unknown>;
    const createdMs = typeof attr.pool_created_at === "string" ? Date.parse(attr.pool_created_at) : NaN;
    const dexRaw = row?.relationships?.dex?.data?.id || "";
    const dex = dexRaw ? dexRaw.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "Solana DEX";

    out.push({
      mint,
      pool: typeof attr.address === "string" ? attr.address : "",
      symbol,
      name,
      decimals: Math.max(0, Math.min(12, Math.round(num(tmeta?.decimals) ?? 6))),
      iconUrl: imageUrl,
      dex,
      price: num(attr.base_token_price_usd),
      mcap: num(attr.market_cap_usd) ?? num(attr.fdv_usd),
      liquidity: num(attr.reserve_in_usd),
      vol5m: num(vol.m5) ?? 0,
      vol1h: num(vol.h1) ?? 0,
      vol24h: num(vol.h24) ?? 0,
      change5m: num(chg.m5),
      change1h: num(chg.h1),
      change24h: num(chg.h24),
      buys1h,
      sells1h,
      buyRatio1h: tot1h >= 5 ? Math.round((buys1h / tot1h) * 1000) / 10 : null,
      traders1h: Math.max(0, Math.round(num(h1.unique_traders) ?? 0)),
      createdAt: Number.isFinite(createdMs) ? createdMs : null,
    });
  }
  return out;
}

export async function cgScanner(preset: ScannerPreset): Promise<CgPoolToken[]> {
  let path: string;
  switch (preset) {
    case "smart":
      path =
        "/onchain/pools/megafilter?networks=solana&sort=h1_trending&reserve_in_usd_min=30000&fdv_usd_min=100000&fdv_usd_max=2000000&include=base_token,dex&page=1";
      break;
    case "momentum":
      path =
        "/onchain/pools/megafilter?networks=solana&sort=m5_trending&reserve_in_usd_min=15000&h1_volume_usd_min=15000&include=base_token,dex&page=1";
      break;
    case "new_hot":
      path = "/onchain/networks/solana/new_pools?include=base_token,dex&page=1";
      break;
    case "volume":
      path =
        "/onchain/pools/megafilter?networks=solana&sort=h24_volume_usd_desc&reserve_in_usd_min=50000&include=base_token,dex&page=1";
      break;
    case "raydium_gems":
      path =
        "/onchain/pools/megafilter?networks=solana&dexes=raydium,pumpswap,meteora&sort=h6_trending&reserve_in_usd_min=25000&fdv_usd_min=50000&fdv_usd_max=5000000&include=base_token,dex&page=1";
      break;
  }
  const raw = await cgProJson(path, 20_000);
  const rows = parsePoolList(raw);
  if (preset === "smart") {
    const highBuy = rows.filter((r) => (r.buyRatio1h ?? 0) >= 55);
    return (highBuy.length >= 6 ? highBuy : rows).sort((a, b) => (b.buyRatio1h ?? 0) - (a.buyRatio1h ?? 0) || b.vol1h - a.vol1h);
  }
  if (preset === "new_hot") {
    return rows.filter((r) => (r.liquidity ?? 0) >= 5000 || r.vol1h >= 2000);
  }
  return rows;
}

export async function cgSearchPools(query: string): Promise<CgPoolToken[]> {
  const q = query.trim().slice(0, 64);
  if (!q || !hasCgPro()) return [];
  const raw = await cgProJson(
    `/onchain/search/pools?query=${encodeURIComponent(q)}&network=solana&include=base_token,dex&page=1`,
    30_000,
  );
  return parsePoolList(raw);
}

/* ---------------- 4b. Batch 100-Mint Live Prices (Wallet X-Ray) ---------------- */
export type CgBatchPrices = Record<string, { usd: number; change24h: number | null }>;

export async function cgBatchTokenPrices(mints: string[]): Promise<CgBatchPrices> {
  if (!hasCgPro()) return {};
  const clean = [...new Set(mints.filter((m) => MINT_RE.test(m)))].slice(0, 100);
  if (!clean.length) return {};
  const raw = await cgProJson<{
    data?: {
      attributes?: {
        token_prices?: Record<string, string | null>;
        h24_price_change_percentage?: Record<string, string | null>;
      };
    };
  }>(
    `/onchain/simple/networks/solana/token_price/${clean.join(",")}?include_24hr_price_change=true`,
    15_000,
  );
  const prices = raw?.data?.attributes?.token_prices || {};
  const changes = raw?.data?.attributes?.h24_price_change_percentage || {};
  const out: CgBatchPrices = {};
  for (const mint of clean) {
    const p = num(prices[mint]);
    if (p !== null && p > 0) {
      out[mint] = { usd: p, change24h: num(changes[mint]) };
    }
  }
  return out;
}

/* ---------------- 5. Whale Swap Tape ($1,000+ filtered pool trades) ---------------- */
export interface CgWhaleTrade {
  id: string;
  time: number;
  side: "buy" | "sell";
  usd: number;
  price: number;
  amount: number;
  wallet: string;
  txHash: string;
}

export async function cgPrimaryPool(mint: string): Promise<string | null> {
  if (!MINT_RE.test(mint) || !hasCgPro()) return null;
  const hit = POOL_CACHE.get(mint);
  if (hit && Date.now() - hit.at < (hit.pool ? 30 * 60_000 : 5 * 60_000)) return hit.pool;
  const raw = await cgProJson<{ data?: Array<{ attributes?: { address?: string } }> }>(
    `/onchain/networks/solana/tokens/${mint}/pools?page=1&sort=h24_tx_count_desc`,
    300_000,
  );
  const pool = raw?.data?.[0]?.attributes?.address || null;
  if (POOL_CACHE.size >= 4000) POOL_CACHE.clear();
  POOL_CACHE.set(mint, { at: Date.now(), pool });
  return pool;
}

export function parseWhaleTrades(raw: unknown, mint: string): CgWhaleTrade[] {
  const list = (raw as { data?: Array<{ id?: string; attributes?: Record<string, unknown> }> })?.data;
  if (!Array.isArray(list)) return [];
  const out: CgWhaleTrade[] = [];
  for (const row of list) {
    const a = row?.attributes || {};
    const usd = num(a.volume_in_usd) ?? 0;
    const ts = typeof a.block_timestamp === "string" ? Date.parse(a.block_timestamp) : NaN;
    const wallet = typeof a.tx_from_address === "string" ? a.tx_from_address : "";
    const txHash = typeof a.tx_hash === "string" ? a.tx_hash : "";
    if (!Number.isFinite(ts) || !wallet || usd <= 0) continue;
    const fromIsMint = a.from_token_address === mint;
    const toIsMint = a.to_token_address === mint;
    const kind = a.kind === "sell" ? "sell" : "buy";
    const side: "buy" | "sell" = toIsMint ? "buy" : fromIsMint ? "sell" : kind;
    const amount = side === "buy" ? num(a.to_token_amount) ?? 0 : num(a.from_token_amount) ?? 0;
    const price = side === "buy" ? num(a.price_to_in_usd) ?? 0 : num(a.price_from_in_usd) ?? 0;
    out.push({
      id: row.id || txHash || `${ts}-${wallet}`,
      time: ts,
      side,
      usd,
      price,
      amount,
      wallet,
      txHash,
    });
  }
  return out.sort((a, b) => b.time - a.time);
}

export async function cgWhaleTrades(mint: string, minUsd = 1000, poolHint?: string | null): Promise<{ pool: string | null; trades: CgWhaleTrade[] }> {
  if (!MINT_RE.test(mint) || !hasCgPro()) return { pool: null, trades: [] };
  const pool = poolHint && MINT_RE.test(poolHint) ? poolHint : await cgPrimaryPool(mint);
  if (!pool) return { pool: null, trades: [] };
  const minVal = Math.max(100, Math.min(1_000_000, Math.round(minUsd)));
  const raw = await cgProJson(
    `/onchain/networks/solana/pools/${pool}/trades?trade_volume_in_usd_greater_than=${minVal}`,
    15_000,
  );
  return { pool, trades: parseWhaleTrades(raw, mint) };
}

/* ---------------- 6. Market Context & Sector Narratives ---------------- */
export interface CgSectorNarrative {
  id: string;
  name: string;
  change24h: number;
  marketCap: number;
  volume24h: number;
}

export interface CgTrendingCoin {
  id: string;
  symbol: string;
  name: string;
  rank: number | null;
  change24h: number | null;
}

export interface CgMarketNarratives {
  solUsd: number | null;
  solChange24h: number | null;
  btcUsd: number | null;
  btcChange24h: number | null;
  ethUsd: number | null;
  ethChange24h: number | null;
  sectors: CgSectorNarrative[];
  trending: CgTrendingCoin[];
  updatedAt: number;
}

const FEATURED_SECTORS = new Set([
  "solana-meme-coins",
  "artificial-intelligence",
  "ai-agents",
  "depin",
  "real-world-assets-rwa",
  "solana-ecosystem",
  "meme-token",
  "decentralized-finance-defi",
  "gaming",
  "layer-1",
]);

export function filterLiquidSectors(raw: unknown): CgSectorNarrative[] {
  if (!Array.isArray(raw)) return [];
  const featured: CgSectorNarrative[] = [];
  const movers: CgSectorNarrative[] = [];
  for (const row of raw as Record<string, unknown>[]) {
    const id = typeof row.id === "string" ? row.id : "";
    const name = typeof row.name === "string" ? row.name : "";
    const mc = num(row.market_cap) ?? 0;
    const ch = num(row.market_cap_change_24h);
    const vol = num(row.volume_24h) ?? 0;
    if (!id || !name || ch === null || Math.abs(ch) > 250) continue;
    if (mc < 150_000_000 || vol < 10_000_000) continue;
    const item: CgSectorNarrative = {
      id,
      name: name
        .replace(/Real World Assets \(RWA\)/i, "RWA")
        .replace(/Artificial Intelligence \(AI\)/i, "AI")
        .replace(/Solana Meme Coins/i, "Solana Meme")
        .replace(/Decentralized Finance \(DeFi\)/i, "DeFi"),
      change24h: Math.round(ch * 100) / 100,
      marketCap: mc,
      volume24h: vol,
    };
    if (FEATURED_SECTORS.has(id)) featured.push(item);
    else movers.push(item);
  }
  featured.sort((a, b) => b.change24h - a.change24h);
  movers.sort((a, b) => b.change24h - a.change24h);
  return [...featured, ...movers].slice(0, 10);
}

export async function cgMarketNarratives(): Promise<CgMarketNarratives | null> {
  if (!hasCgPro()) return null;
  const [pricesRaw, catsRaw, trendRaw] = await Promise.all([
    cgProJson<Record<string, { usd?: number; usd_24h_change?: number }>>(
      "/simple/price?ids=solana,bitcoin,ethereum&vs_currencies=usd&include_24hr_change=true",
      30_000,
    ),
    cgProJson<unknown[]>("/coins/categories?order=market_cap_change_24h_desc", 120_000),
    cgProJson<{ coins?: Array<{ item?: Record<string, unknown> }> }>("/search/trending", 120_000),
  ]);
  const trending: CgTrendingCoin[] = [];
  for (const row of trendRaw?.coins || []) {
    const it = row?.item;
    if (!it || typeof it.symbol !== "string") continue;
    const data = it.data as { price_change_percentage_24h?: { usd?: number } } | undefined;
    trending.push({
      id: String(it.id || it.symbol),
      symbol: String(it.symbol).toUpperCase().slice(0, 12),
      name: String(it.name || it.symbol).slice(0, 32),
      rank: num(it.market_cap_rank),
      change24h: num(data?.price_change_percentage_24h?.usd),
    });
  }
  return {
    solUsd: num(pricesRaw?.solana?.usd),
    solChange24h: num(pricesRaw?.solana?.usd_24h_change),
    btcUsd: num(pricesRaw?.bitcoin?.usd),
    btcChange24h: num(pricesRaw?.bitcoin?.usd_24h_change),
    ethUsd: num(pricesRaw?.ethereum?.usd),
    ethChange24h: num(pricesRaw?.ethereum?.usd_24h_change),
    sectors: filterLiquidSectors(catsRaw),
    trending: trending.slice(0, 8),
    updatedAt: Date.now(),
  };
}

/* ---------------- 7. Universal Single-Token Lookup (never 503 when Jupiter 429s) ---------------- */
export interface CgTokenDetail {
  mint: string;
  name: string;
  symbol: string;
  decimals: number;
  iconUrl: string | null;
  price: number | null;
  mcap: number | null;
  fdv: number | null;
  liquidity: number | null;
  vol24h: number;
  vol1h: number;
  vol5m: number;
  change24h: number | null;
  change1h: number | null;
  change5m: number | null;
  buys1h: number;
  sells1h: number;
  pool: string | null;
  dex: string | null;
  createdAt: number | null;
}

export async function cgTokenDetail(mint: string): Promise<CgTokenDetail | null> {
  if (!MINT_RE.test(mint) || !hasCgPro()) return null;
  const raw = await cgProJson<{
    data?: {
      attributes?: Record<string, unknown>;
      relationships?: { top_pools?: { data?: Array<{ id?: string }> } };
    };
    included?: Array<{
      id?: string;
      type?: string;
      attributes?: Record<string, unknown>;
      relationships?: { dex?: { data?: { id?: string } } };
    }>;
  }>(`/onchain/networks/solana/tokens/${mint}?include=top_pools`, 20_000);
  const attr = raw?.data?.attributes;
  if (!attr) return null;
  const topPoolId = raw?.data?.relationships?.top_pools?.data?.[0]?.id || "";
  const poolObj = (raw?.included || []).find((x) => x?.type === "pool" && (x.id === topPoolId || !topPoolId)) || null;
  const pa = poolObj?.attributes || {};
  const vol = (pa.volume_usd || attr.volume_usd || {}) as Record<string, unknown>;
  const chg = (pa.price_change_percentage || {}) as Record<string, unknown>;
  const tx = (pa.transactions || {}) as Record<string, { buys?: number; sells?: number }>;
  const h1 = tx.h1 || {};
  const createdMs = typeof pa.pool_created_at === "string" ? Date.parse(pa.pool_created_at) : NaN;
  const dexRaw = poolObj?.relationships?.dex?.data?.id || "";
  const poolAddr = typeof pa.address === "string" ? pa.address : topPoolId.includes("_") ? topPoolId.split("_", 2)[1] : null;
  const img = typeof attr.image_url === "string" && attr.image_url.startsWith("http") ? attr.image_url : null;
  return {
    mint,
    name: String(attr.name || attr.symbol || mint.slice(0, 6)).slice(0, 64),
    symbol: String(attr.symbol || mint.slice(0, 6)).slice(0, 24),
    decimals: Math.max(0, Math.min(12, Math.round(num(attr.decimals) ?? 6))),
    iconUrl: img,
    price: num(attr.price_usd) ?? num(pa.base_token_price_usd),
    mcap: num(attr.market_cap_usd) ?? num(pa.market_cap_usd) ?? num(attr.fdv_usd) ?? num(pa.fdv_usd),
    fdv: num(attr.fdv_usd) ?? num(pa.fdv_usd),
    liquidity: num(attr.total_reserve_in_usd) ?? num(pa.reserve_in_usd),
    vol24h: num(vol.h24) ?? 0,
    vol1h: num(vol.h1) ?? 0,
    vol5m: num(vol.m5) ?? 0,
    change24h: num(chg.h24),
    change1h: num(chg.h1),
    change5m: num(chg.m5),
    buys1h: Math.max(0, Math.round(num(h1.buys) ?? 0)),
    sells1h: Math.max(0, Math.round(num(h1.sells) ?? 0)),
    pool: poolAddr,
    dex: dexRaw ? dexRaw.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : null,
    createdAt: Number.isFinite(createdMs) ? createdMs : null,
  };
}
