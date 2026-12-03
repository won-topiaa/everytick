import { cgSearchPools, cgTokenDetail } from "@/features/spot/server/coingecko";
import { rememberIcon, searchTokens } from "@/features/spot/server/tokens";
import { allow, clientIp } from "@/lib/server/ratelimit";

export const dynamic = "force-dynamic";
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

interface DsPair {
  chainId?: string;
  dexId?: string;
  pairAddress?: string;
  pairCreatedAt?: number;
  priceUsd?: string;
  fdv?: number;
  marketCap?: number;
  liquidity?: { usd?: number };
  volume?: { m5?: number; h1?: number; h24?: number };
  priceChange?: { m5?: number; h1?: number; h24?: number };
  txns?: { h1?: { buys?: number; sells?: number } };
  info?: { imageUrl?: string };
  baseToken?: { address?: string; name?: string; symbol?: string };
}

const dsCache = new Map<string, { at: number; pairs: DsPair[] }>();
async function dexScreenerSolanaSearch(query: string): Promise<DsPair[]> {
  const key = query.toLowerCase();
  const hit = dsCache.get(key);
  if (hit && Date.now() - hit.at < 30_000) return hit.pairs;
  try {
    const r = await fetch(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(query)}`, {
      headers: {
        accept: "application/json",
        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
      },
      signal: AbortSignal.timeout(2500),
    });
    if (!r.ok) return [];
    const j = (await r.json()) as { pairs?: DsPair[] };
    const pairs = (j?.pairs || []).filter((p) => p?.chainId === "solana" && MINT_RE.test(p?.baseToken?.address || ""));
    if (dsCache.size > 400) dsCache.clear();
    dsCache.set(key, { at: Date.now(), pairs });
    return pairs;
  } catch {
    return [];
  }
}

export async function GET(req: Request) {
  if (!allow("tokens-search:" + clientIp(req), 1, 5, 25)) return Response.json({ error: "rate limited" }, { status: 429 });
  const q = (new URL(req.url).searchParams.get("q") || "").trim();
  if (!q.length || q.length > 128) return Response.json({ items: [] });

  try {
    const isMint = MINT_RE.test(q);
    // Run Local+Jupiter, CoinGecko Pro, and DexScreener Solana search in parallel so EVERY Solana token is found!
    const [baseRes, cgPools, cgExact, dsPairs] = await Promise.all([
      searchTokens(q),
      q.length >= 2 && !isMint ? cgSearchPools(q).catch(() => []) : Promise.resolve([]),
      isMint ? cgTokenDetail(q).catch(() => null) : Promise.resolve(null),
      q.length >= 2 ? dexScreenerSolanaSearch(q).catch(() => []) : Promise.resolve([]),
    ]);

    const items = Array.isArray(baseRes.items) ? [...baseRes.items] : [];
    const seen = new Set(items.map((x) => x.mint));

    if (cgExact && !seen.has(cgExact.mint)) {
      seen.add(cgExact.mint);
      if (cgExact.iconUrl) rememberIcon(cgExact.mint, cgExact.iconUrl);
      items.unshift({
        mint: cgExact.mint,
        name: cgExact.name,
        symbol: cgExact.symbol,
        icon: `/api/tokens/icon/${cgExact.mint}`,
        decimals: cgExact.decimals,
        dev: null,
        launchpad: cgExact.dex,
        verified: false,
        price: cgExact.price,
        mcap: cgExact.mcap,
        fdv: cgExact.fdv,
        liquidity: cgExact.liquidity,
        vol24h: cgExact.vol24h,
        vol1h: cgExact.vol1h,
        vol5m: cgExact.vol5m,
        buyUsd1h: null,
        sellUsd1h: null,
        change24h: cgExact.change24h,
        change1h: cgExact.change1h,
        change5m: cgExact.change5m,
        buys1h: cgExact.buys1h,
        sells1h: cgExact.sells1h,
        traders1h: 0,
        holders: null,
        dev_pct: null,
        top10_pct: null,
        mintRenounced: null,
        freezeRenounced: null,
        organic: null,
        createdAt: cgExact.createdAt,
        curve: null,
        graduatedAt: null,
        graduatedPool: cgExact.pool,
        ageSec: cgExact.createdAt ? Math.max(0, Math.floor((Date.now() - cgExact.createdAt) / 1000)) : null,
        risk: 0,
        flags: [],
        socials: {},
        program: "spl",
      } as unknown as (typeof items)[number]);
    }

    for (const p of cgPools) {
      if (seen.has(p.mint)) continue;
      seen.add(p.mint);
      if (p.iconUrl) rememberIcon(p.mint, p.iconUrl);
      items.push({
        mint: p.mint,
        name: p.name,
        symbol: p.symbol,
        icon: `/api/tokens/icon/${p.mint}`,
        decimals: p.decimals,
        dev: null,
        launchpad: p.dex,
        verified: false,
        price: p.price,
        mcap: p.mcap,
        fdv: p.mcap,
        liquidity: p.liquidity,
        vol24h: p.vol24h,
        vol1h: p.vol1h,
        vol5m: p.vol5m,
        buyUsd1h: null,
        sellUsd1h: null,
        change24h: p.change24h,
        change1h: p.change1h,
        change5m: p.change5m,
        buys1h: p.buys1h,
        sells1h: p.sells1h,
        traders1h: p.traders1h,
        holders: null,
        dev_pct: null,
        top10_pct: null,
        mintRenounced: null,
        freezeRenounced: null,
        organic: null,
        createdAt: p.createdAt,
        curve: null,
        graduatedAt: null,
        graduatedPool: p.pool || null,
        ageSec: p.createdAt ? Math.max(0, Math.floor((Date.now() - p.createdAt) / 1000)) : null,
        risk: 0,
        flags: [],
        socials: {},
        program: "spl",
      } as unknown as (typeof items)[number]);
    }

    for (const dp of dsPairs) {
      const mint = dp.baseToken?.address || "";
      if (!mint || seen.has(mint)) continue;
      const sym = String(dp.baseToken?.symbol || mint.slice(0, 6));
      const nm = String(dp.baseToken?.name || sym);
      // Avoid DexScreener matching random mint address substrings when user searched by ticker
      if (!isMint && !sym.toLowerCase().includes(q.toLowerCase()) && !nm.toLowerCase().includes(q.toLowerCase())) {
        continue;
      }
      seen.add(mint);
      if (dp.info?.imageUrl) rememberIcon(mint, dp.info.imageUrl);
      const px = dp.priceUsd ? Number(dp.priceUsd) : null;
      items.push({
        mint,
        name: nm,
        symbol: sym,
        icon: `/api/tokens/icon/${mint}`,
        decimals: 6,
        dev: null,
        launchpad: dp.dexId || null,
        verified: false,
        price: px && Number.isFinite(px) ? px : null,
        mcap: dp.marketCap ?? dp.fdv ?? null,
        fdv: dp.fdv ?? dp.marketCap ?? null,
        liquidity: dp.liquidity?.usd ?? null,
        vol24h: dp.volume?.h24 ?? 0,
        vol1h: dp.volume?.h1 ?? 0,
        vol5m: dp.volume?.m5 ?? 0,
        buyUsd1h: null,
        sellUsd1h: null,
        change24h: dp.priceChange?.h24 ?? null,
        change1h: dp.priceChange?.h1 ?? null,
        change5m: dp.priceChange?.m5 ?? null,
        buys1h: dp.txns?.h1?.buys ?? 0,
        sells1h: dp.txns?.h1?.sells ?? 0,
        traders1h: 0,
        holders: null,
        dev_pct: null,
        top10_pct: null,
        mintRenounced: null,
        freezeRenounced: null,
        organic: null,
        createdAt: dp.pairCreatedAt ?? null,
        curve: null,
        graduatedAt: null,
        graduatedPool: dp.pairAddress || null,
        ageSec: dp.pairCreatedAt ? Math.max(0, Math.floor((Date.now() - dp.pairCreatedAt) / 1000)) : null,
        risk: 0,
        flags: [],
        socials: {},
        program: "spl",
      } as unknown as (typeof items)[number]);
    }

    // Rank merged list: exact mint/symbol first, then starts-with, then contains, then MC/liquidity descending
    const ql = q.toLowerCase();
    const scoreOf = (x: { mint?: string; symbol?: string; name?: string; verified?: boolean }) => {
      const sym = (x.symbol || "").toLowerCase();
      const nm = (x.name || "").toLowerCase();
      return (
        (x.mint === q ? 16 : sym === ql ? 10 : sym.startsWith(ql) ? 7 : nm === ql ? 6 : nm.startsWith(ql) ? 5 : sym.includes(ql) ? 4 : nm.includes(ql) ? 3 : 0) +
        (x.verified ? 3 : 0)
      );
    };
    items.sort(
      (a, b) =>
        scoreOf(b) - scoreOf(a) ||
        (Number(b.mcap || 0) - Number(a.mcap || 0)) ||
        (Number(b.liquidity || 0) - Number(a.liquidity || 0)) ||
        (Number(b.vol24h || 0) - Number(a.vol24h || 0)),
    );

    return Response.json({ ...baseRes, items: items.slice(0, 40) }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ items: [], partial: true, error: String((e as Error).message) });
  }
}
