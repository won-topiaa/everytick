import { allow, clientIp } from "@/lib/server/ratelimit";
import { readExternalAtomicLendPositions } from "@/features/earn/server/multipool";
import { readP0CrossMarginSummary, listP0CollateralBanks } from "@/features/earn/server/p0multiply";
import { fetchKaminoMarketReserves, obligationPositions, readObligations } from "@/features/earn/server/lend/kamino";
import { KAMINO_ATOMIC_MARKETS, canonicalAtomicPerpSymbol } from "@/features/earn/model/flashmultiply";
import { USDC } from "@/features/wallet/model/pnl";
import { canon } from "@/features/perps/model/venues";
import type { VenuePosition } from "@/features/perps/model/venuetrade";

export const dynamic = "force-dynamic";
const KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Pure Zero-Perp Prime Positions & Unified Cross-Margin API.
 * Aggregates 1-TX Prime positions across all 4 Solana money-blocks (Kamino, Jupiter Lend, Save, 0.xyz)
 * plus the wallet's unified 0.xyz cross-margin collateral/health summary.
 */
export async function GET(req: Request) {
  if (!allow("prime-pos:" + clientIp(req), 1, 12, 40)) {
    return Response.json({ error: "rate limited" }, { status: 429 });
  }
  const wallet = new URL(req.url).searchParams.get("wallet") || "";
  if (!KEY.test(wallet)) {
    return Response.json({ error: "valid wallet required" }, { status: 400 });
  }
  try {
    const [kaminoMarkets, externalPositions, crossMargin, collateralBanks] = await Promise.all([
      Promise.allSettled(
        KAMINO_ATOMIC_MARKETS.map(async (cfg) => {
          const [reserves, obligations] = await Promise.all([
            fetchKaminoMarketReserves(cfg.id, 25_000),
            readObligations(wallet, cfg.id),
          ]);
          return { reserves, obligations };
        }),
      ),
      readExternalAtomicLendPositions(wallet).catch(() => [] as VenuePosition[]),
      readP0CrossMarginSummary(wallet).catch(() => ({ accountCount: 0, accounts: [] })),
      listP0CollateralBanks().catch(() => []),
    ]);

    const positions: VenuePosition[] = [...externalPositions];
    for (const item of kaminoMarkets) {
      if (item.status !== "fulfilled") continue;
      const { reserves, obligations } = item.value;
      if (!obligations.length) continue;
      const acct = obligationPositions(obligations, reserves);
      if (!(acct.suppliedUsd >= 0.5 && acct.borrowedUsd >= 0.25)) continue;
      const supplied = acct.positions.filter((p) => p.side === "supplied" && p.usd >= 0.25);
      const borrowed = acct.positions.filter((p) => p.side === "borrowed" && p.usd >= 0.25);
      const usdcSup = supplied.find((p) => p.symbol === "USDC");
      const usdcBor = borrowed.find((p) => p.symbol === "USDC");
      const resById = new Map(reserves.map((r) => [r.id, r]));

      if (usdcBor) {
        for (const sup of supplied) {
          if (sup.symbol === "USDC") continue;
          const res = resById.get(sup.id);
          if (!res || res.mint === USDC || !(res.unitPriceUsd && res.unitPriceUsd > 0)) continue;
          const equity = Math.max(0.01, sup.usd - usdcBor.usd);
          const lev = Math.max(1, sup.usd / equity);
          if (lev < 1.05) continue;
          const liqLtv = Math.min(0.92, Math.max(0.65, (res.maxLtv || 0.74) + 0.06));
          positions.push({
            venue: "jupiter",
            id: `kamino:${sup.id}:${usdcBor.id}`,
            market: sup.id,
            symbol: canon(canonicalAtomicPerpSymbol(sup.symbol)),
            side: "long",
            sizeUsd: sup.usd,
            collateralUsd: equity,
            collateralToken: "USDC",
            entry: null,
            mark: res.unitPriceUsd,
            liq: res.unitPriceUsd * (usdcBor.usd / (sup.usd * liqLtv)),
            pnlUsd: null,
            leverage: lev,
            carryYear: (sup.apy ?? 0) * (sup.usd / equity) - (usdcBor.apy ?? 0) * (usdcBor.usd / equity),
            atomic: { protocol: "kamino", collReserveId: sup.id, debtReserveId: usdcBor.id },
          });
        }
      }

      if (usdcSup) {
        for (const bor of borrowed) {
          if (bor.symbol === "USDC") continue;
          const res = resById.get(bor.id);
          if (!res || res.mint === USDC || !(res.unitPriceUsd && res.unitPriceUsd > 0)) continue;
          const equity = Math.max(0.01, usdcSup.usd - bor.usd);
          const lev = Math.max(1, bor.usd / equity);
          if (lev < 1.05) continue;
          const usdcRes = resById.get(usdcSup.id);
          const liqLtv = Math.min(0.92, Math.max(0.75, (usdcRes?.maxLtv || 0.8) + 0.08));
          positions.push({
            venue: "jupiter",
            id: `kamino:${usdcSup.id}:${bor.id}`,
            market: bor.id,
            symbol: canon(canonicalAtomicPerpSymbol(bor.symbol)),
            side: "short",
            sizeUsd: bor.usd,
            collateralUsd: equity,
            collateralToken: "USDC",
            entry: null,
            mark: res.unitPriceUsd,
            liq: res.unitPriceUsd * ((usdcSup.usd * liqLtv) / bor.usd),
            pnlUsd: null,
            leverage: lev,
            carryYear: (usdcSup.apy ?? 0) * (usdcSup.usd / equity) - (bor.apy ?? 0) * (bor.usd / equity),
            atomic: { protocol: "kamino", collReserveId: usdcSup.id, debtReserveId: bor.id },
          });
        }
      }
    }

    return Response.json(
      { at: Date.now(), count: positions.length, positions, crossMargin, collateralBanks },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    return Response.json({ error: String((e as Error).message || "Prime positions unavailable") }, { status: 502 });
  }
}
