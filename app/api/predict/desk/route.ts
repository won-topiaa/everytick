/**
 * Unified Solana Prediction Market Pro Desk API (`/api/predict/desk`).
 *
 * Combines in a single cached server call:
 * 1. Live Polymarket + Kalshi events with deterministic cross-venue spread & arbitrage detection
 * 2. Live Solana tokenized equities & crypto quotes (xStocks, SOL, BTC, JLP, JITOSOL) from Prime pools
 * 3. Upcoming BLS/Fed Macro Catalysts (CPI, FOMC, Payrolls, GDP) with historical SPX & BTC moves
 */
import { cachedJson } from "@/lib/server/memo";
import { getPredictEvents } from "@/features/predict/server/events";
import { matchCrossVenue, type LinkedAssetQuote, type MacroCatalyst } from "@/features/predict/model/crossvenue";
import { listMultiPoolAtomicMarkets } from "@/features/earn/server/multipool";
import type { ReleasesPayload } from "@/features/asset/server/releases";

export const dynamic = "force-dynamic";

const EQUITY_SYMS = new Set(["SPY", "QQQ", "NVDA", "TSLA", "AAPL", "GOOGL", "META", "MSFT", "AMZN", "MSTR", "COIN", "HOOD", "CRCL", "PLTR"]);
const FX_GOLD_SYMS = new Set(["GOLD", "SILVER", "GBPUSD", "EURUSD", "PAXG", "XAUT"]);
const YIELD_SYMS = new Set(["JLP", "JITOSOL", "JUPSOL", "MSOL", "INF", "BSOL"]);

function classify(sym: string, raw: string): LinkedAssetQuote["category"] {
  const u = sym.toUpperCase();
  const r = raw.toUpperCase();
  if (EQUITY_SYMS.has(u) || (r.endsWith("X") && r.length >= 4 && !r.startsWith("X"))) return "Equities";
  if (FX_GOLD_SYMS.has(u) || FX_GOLD_SYMS.has(r)) return "Commodities & FX";
  if (YIELD_SYMS.has(u) || YIELD_SYMS.has(r)) return "Yield";
  return "Crypto";
}

async function fetchMacroCatalysts(): Promise<MacroCatalyst[]> {
  try {
    const base = process.env.WORKER_URL || `http://127.0.0.1:${process.env.PORT || 3110}`;
    const r = await fetch(base + "/api/worker/releases", { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return [];
    const j = (await r.json()) as ReleasesPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    const out: MacroCatalyst[] = [];
    for (const ind of j.indicators || []) {
      if (!ind.next || ind.next < nowSec - 3600) continue;
      const spxUp = ind.stats?.SPX?.up?.[60]?.medianAbs ?? ind.stats?.SPX?.all?.[60]?.medianAbs ?? null;
      const btcUp = ind.stats?.BTC?.up?.[60]?.medianAbs ?? ind.stats?.BTC?.all?.[60]?.medianAbs ?? null;
      out.push({
        id: ind.id,
        name: ind.name,
        full: ind.full,
        agency: ind.agency,
        nextUnix: ind.next,
        spxMovePct: typeof spxUp === "number" && Number.isFinite(spxUp) ? +spxUp.toFixed(2) : null,
        btcMovePct: typeof btcUp === "number" && Number.isFinite(btcUp) ? +btcUp.toFixed(2) : null,
      });
    }
    return out.sort((a, b) => a.nextUnix - b.nextUnix).slice(0, 6);
  } catch {
    return [];
  }
}

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const category = (q.get("category") || "trending").toLowerCase().replace(/[^a-z0-9-]/g, "") || "trending";
  try {
    return await cachedJson(
      "predict:desk:v1:" + category,
      15_000,
      async () => {
        const [polyRes, kalshiRes, primeRaw, releases] = await Promise.all([
          getPredictEvents("polymarket", category).catch(() => ({ events: [], source: "direct" as const, jupiterReady: false })),
          getPredictEvents("kalshi", category).catch(() => ({ events: [], source: "direct" as const, jupiterReady: false })),
          listMultiPoolAtomicMarkets().catch(() => []),
          fetchMacroCatalysts(),
        ]);

        const { poly, kalshi } = matchCrossVenue(polyRes.events, kalshiRes.events);
        const allEvents = [...poly, ...kalshi].sort(
          (a, b) => (b.volume24h || b.volume) - (a.volume24h || a.volume),
        );
        const arbCount = poly.filter((e) => e.counterpart && e.counterpart.spreadCents >= 1).length;

        const assetQuotes: Record<string, LinkedAssetQuote> = {};
        for (const m of primeRaw) {
          const sym = m.perpSymbol.toUpperCase();
          const longPools = m.pools.filter((p) => p.canLong);
          const shortPools = m.pools.filter((p) => p.canShort);
          const bestLong = longPools.sort((a, b) => b.maxLongLeverage - a.maxLongLeverage)[0];
          const bestShort = shortPools.sort((a, b) => b.maxShortLeverage - a.maxShortLeverage)[0];
          const prev = assetQuotes[sym];
          const levL = bestLong ? +bestLong.maxLongLeverage.toFixed(1) : 1;
          if (prev && prev.maxLongLeverage >= levL) continue;
          assetQuotes[sym] = {
            symbol: sym,
            spotSymbol: m.symbol,
            category: classify(sym, m.symbol),
            mint: m.mint,
            priceUsd: m.priceUsd,
            maxLongLeverage: levL,
            maxShortLeverage: bestShort ? +bestShort.maxShortLeverage.toFixed(1) : 0,
            supplyYield: bestLong ? +(bestLong.supplyApy || 0).toFixed(4) : null,
          };
        }

        return {
          updatedAt: Date.now(),
          category,
          events: allEvents,
          arbCount,
          assetQuotes,
          releases,
          jupiterReady: polyRes.jupiterReady || kalshiRes.jupiterReady,
        };
      },
      { "cache-control": "public, max-age=10, s-maxage=20, stale-while-revalidate=60" },
    );
  } catch {
    return Response.json(
      { error: "Prediction desk temporarily unavailable.", events: [], arbCount: 0, assetQuotes: {}, releases: [] },
      { status: 503 },
    );
  }
}
