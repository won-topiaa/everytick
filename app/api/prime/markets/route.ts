import { listMultiPoolAtomicMarkets } from "@/features/earn/server/multipool";
import { cachedJson } from "@/lib/server/memo";

export const dynamic = "force-dynamic";

const EQUITY_SYMS = new Set(["SPY", "QQQ", "NVDA", "TSLA", "AAPL", "GOOGL", "META", "MSFT", "AMZN", "MSTR", "COIN", "HOOD", "CRCL", "PLTR", "STRC"]);
const FX_GOLD_SYMS = new Set(["GOLD", "SILVER", "GBPUSD", "EURUSD", "PAXG", "XAUT", "TGBP", "EUROP"]);
const YIELD_SYMS = new Set(["JLP", "JITOSOL", "JUPSOL", "MSOL", "INF", "DFDVSOL", "RKUSOL", "BSOL", "DSOL", "JAPANSOL", "PST", "SYRUPUSDC", "SUSDAI"]);

function classifyPrime(sym: string, raw: string): "Equities" | "Crypto" | "Commodities & FX" | "Yield" {
  const u = sym.toUpperCase();
  const r = raw.toUpperCase();
  if (EQUITY_SYMS.has(u) || (r.endsWith("X") && r.length >= 4 && !r.startsWith("X"))) return "Equities";
  if (FX_GOLD_SYMS.has(u) || FX_GOLD_SYMS.has(r)) return "Commodities & FX";
  if (YIELD_SYMS.has(u) || YIELD_SYMS.has(r)) return "Yield";
  return "Crypto";
}

/**
 * CEX-grade unified Prime Markets directory compiled from live Solana spot & lending liquidity.
 * Exposes zero underlying DeFi protocol jargon: traders see clean CEX fields (symbol, price,
 * max long/short leverage, executable depth, 0% funding, and borrow rate).
 */
export async function GET() {
  try {
    return await cachedJson("prime-markets-v1", 15_000, async () => {
      const raw = await listMultiPoolAtomicMarkets();
      const mapped = raw.map((m) => {
        const longPools = m.pools.filter((p) => p.canLong);
        const shortPools = m.pools.filter((p) => p.canShort);
        const bestLong = longPools.sort((a, b) => b.maxLongLeverage - a.maxLongLeverage || b.availUsdcUsd - a.availUsdcUsd)[0] ?? null;
        const bestShort = shortPools.sort((a, b) => b.maxShortLeverage - a.maxShortLeverage || b.availBorrowUsd - a.availBorrowUsd)[0] ?? null;
        const maxLongUsd = Math.round(longPools.reduce((s, p) => s + Math.max(0, p.availUsdcUsd || 0), 0));
        const maxShortUsd = Math.round(shortPools.reduce((s, p) => s + Math.max(0, p.availBorrowUsd || 0), 0));
        return {
          symbol: m.perpSymbol,
          spotSymbol: m.symbol,
          category: classifyPrime(m.perpSymbol, m.symbol),
          mint: m.mint,
          reserveId: m.reserveId,
          decimals: bestLong?.decimals ?? bestShort?.decimals ?? m.pools[0]?.decimals ?? 6,
          priceUsd: m.priceUsd,
          canLong: Boolean(bestLong),
          canShort: Boolean(bestShort),
          maxLongLeverage: bestLong ? +bestLong.maxLongLeverage.toFixed(2) : 1,
          maxShortLeverage: bestShort ? +bestShort.maxShortLeverage.toFixed(2) : 0,
          maxLongUsd,
          maxShortUsd,
          fundingRate: 0,
          borrowRateLong: bestLong ? +(bestLong.usdcBorrowApy || 0).toFixed(4) : null,
          borrowRateShort: bestShort ? +(bestShort.borrowApy || 0).toFixed(4) : null,
          supplyYield: bestLong ? +(bestLong.supplyApy || 0).toFixed(4) : null,
        };
      });

      // Deduplicate canonical symbols (e.g. cbBTC + WBTC + xBTC + fBTC -> single BTC entry with best leverage & combined depth)
      const bySym = new Map<string, (typeof mapped)[number]>();
      for (const row of mapped) {
        const key = row.symbol.toUpperCase();
        const prev = bySym.get(key);
        if (!prev) {
          bySym.set(key, { ...row });
          continue;
        }
        const betterPrimary =
          row.maxLongLeverage > prev.maxLongLeverage ||
          (row.maxLongLeverage === prev.maxLongLeverage && row.maxLongUsd + row.maxShortUsd > prev.maxLongUsd + prev.maxShortUsd);
        const base = betterPrimary ? { ...row } : { ...prev };
        base.canLong = prev.canLong || row.canLong;
        base.canShort = prev.canShort || row.canShort;
        base.maxLongLeverage = Math.max(prev.maxLongLeverage, row.maxLongLeverage);
        base.maxShortLeverage = Math.max(prev.maxShortLeverage, row.maxShortLeverage);
        base.maxLongUsd = prev.maxLongUsd + row.maxLongUsd;
        base.maxShortUsd = prev.maxShortUsd + row.maxShortUsd;
        bySym.set(key, base);
      }

      const markets = [...bySym.values()].sort((a, b) => (b.maxLongUsd + b.maxShortUsd) - (a.maxLongUsd + a.maxShortUsd));

      return { at: Date.now(), count: markets.length, markets };
    });
  } catch {
    return Response.json({ at: Date.now(), count: 0, markets: [] }, { status: 503 });
  }
}
