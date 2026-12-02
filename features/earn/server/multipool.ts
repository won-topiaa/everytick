import "server-only";
import {
  mergeMultiPoolMarkets,
  rankLendPools,
  type LendPoolCandidate,
  type LendingPoolVenue,
  type UnifiedAtomicMarket,
} from "../model/lend-router";
import {
  buildAtomicMultiply,
  buildAtomicUnwind,
  getSupportedPerpSymbols,
  listAtomicMultiplyMarkets,
  type AtomicMultiplyBuildRequest,
  type AtomicMultiplyBuildResult,
} from "./flashmultiply";
import { buildJupLendAtomicLong, buildJupLendAtomicUnwind, listJupLendAtomicPools, readJupLendAtomicPositions } from "./jupmultiply";
import { buildSaveAtomicPosition, buildSaveAtomicUnwind, listSaveAtomicPools, readSaveAtomicPositions } from "./savemultiply";
import { buildP0AtomicPosition, buildP0AtomicUnwind, listP0AtomicPools, readP0AtomicPositions } from "./p0multiply";
import { VENUE_FEE_BPS } from "@/features/perps/server/venuetrade/fee";
import type { VenuePosition } from "@/features/perps/model/venuetrade";

/**
 * Aggregates live borrowable pools across ALL 4 Solana lending money-blocks:
 *   1. Kamino KLend V2 (Main + Altcoins + xStocks)
 *   2. Jupiter Lend / Fluid Vaults (80-85% LTV Long up to 5.5x)
 *   3. Save / Solend Main Pool (100% borrowWeight Short up to 1.8x)
 *   4. 0.xyz / Project 0 (Unified Cross-Margin, eMode & deep LST/Crypto/Short pools)
 */
export async function listMultiPoolAtomicMarkets(): Promise<UnifiedAtomicMarket[]> {
  const supported = getSupportedPerpSymbols();
  const [kaminoRes, jupRes, saveRes, p0Res] = await Promise.allSettled([
    listAtomicMultiplyMarkets(),
    listJupLendAtomicPools(supported),
    listSaveAtomicPools(supported),
    listP0AtomicPools(supported),
  ]);

  const allPools: LendPoolCandidate[] = [];
  if (kaminoRes.status === "fulfilled") {
    for (const k of kaminoRes.value) {
      allPools.push({
        venue: "kamino",
        poolId: `kamino:${k.reserveId}`,
        reserveId: k.reserveId,
        usdcReserveId: k.usdcReserveId,
        market: k.market,
        marketName: `Kamino ${k.marketName}`,
        lut: k.lut,
        symbol: k.symbol,
        perpSymbol: k.perpSymbol,
        mint: k.mint,
        decimals: k.decimals ?? 9,
        priceUsd: k.priceUsd,
        maxLtvPct: k.maxLtvPct,
        liqThresholdPct: k.liqThresholdPct,
        borrowFactorPct: k.borrowFactorPct ?? 125,
        maxLongLeverage: k.maxLongLeverage,
        maxShortLeverage: k.maxShortLeverage,
        canLong: k.canLong,
        canShort: k.canShort,
        supplyApy: k.supplyApy,
        borrowApy: k.borrowApy,
        usdcSupplyApy: k.usdcSupplyApy,
        usdcBorrowApy: k.usdcBorrowApy,
        suppliedUsd: k.suppliedUsd,
        availBorrowUsd: k.availBorrowUsd,
        availUsdcUsd: k.availUsdcUsd ?? 20_000_000,
        flashFeeBps: k.flashFeeBps,
      });
    }
  }
  if (jupRes.status === "fulfilled") allPools.push(...jupRes.value);
  if (saveRes.status === "fulfilled") allPools.push(...saveRes.value);
  if (p0Res.status === "fulfilled") allPools.push(...p0Res.value);

  return mergeMultiPoolMarkets(allPools, VENUE_FEE_BPS);
}

/**
 * Multi-Lending-Pool 1-TX Router Open:
 * Ranks every eligible pool across Kamino, Jupiter Lend, and Save by best net carry APY + safety headroom,
 * builds & simulates #1 on 1ms local Agave RPC, and transparently fails over to #2/#3 if simulation rejects.
 */
export async function buildMultiPoolAtomicOpen(
  req: AtomicMultiplyBuildRequest & { mint?: string },
): Promise<AtomicMultiplyBuildResult | { ok: false; code: string; message: string; auditIssues?: string[] }> {
  const markets = await listMultiPoolAtomicMarkets();
  const matchedMarket = markets.find(
    (m) =>
      (req.mint && m.mint === req.mint)
      || m.reserveId === req.reserveId
      || m.pools.some((p) => p.reserveId === req.reserveId),
  );
  if (!matchedMarket) {
    // Fallback to direct Kamino reserve builder if caller supplied a specific Kamino reserveId
    return buildAtomicMultiply(req);
  }

  const ranked = rankLendPools(matchedMarket.pools, req.side, req.leverage, req.marginUsd);
  if (!ranked.length) {
    const maxLev = req.side === "long" ? matchedMarket.maxLongLeverage : matchedMarket.maxShortLeverage;
    return {
      ok: false,
      code: "unsafe-plan",
      message: `No lending pool supports ${req.leverage.toFixed(1)}× ${req.side} on ${matchedMarket.symbol} right now (max ${maxLev.toFixed(1)}×).`,
    };
  }

  const solPriceUsd = markets.find((m) => m.perpSymbol === "SOL")?.priceUsd ?? null;
  let lastFail: { ok: false; code: string; message: string; auditIssues?: string[] } | null = null;

  for (const pool of ranked) {
    const res = pool.venue === "juplend"
      ? await buildJupLendAtomicLong(req, pool, solPriceUsd)
      : pool.venue === "save"
        ? await buildSaveAtomicPosition(req, pool)
        : pool.venue === "p0"
          ? await buildP0AtomicPosition(req, pool)
          : await buildAtomicMultiply({ ...req, reserveId: pool.reserveId });
    if (res.ok) return res;
    lastFail = res;
    // Never retry across pools if the user simply lacks wallet USDC/SOL
    if (res.code === "low-usdc" || res.code === "low-sol") return res;
  }

  return lastFail || { ok: false, code: "sim-failed", message: "Could not verify 1-TX atomic position across lending pools." };
}

/** Dispatches 1-TX Atomic Close seamlessly across Kamino, Jupiter Lend, Save, and 0.xyz. */
export async function buildMultiPoolAtomicClose(opts: {
  wallet: string;
  protocol?: LendingPoolVenue;
  collReserveId?: string;
  debtReserveId?: string;
  accountAddress?: string;
  vaultId?: number;
  positionId?: number;
  slippageBps?: number;
}): Promise<{ ok: true; tx: string; bytes: number; cuUsed: number; cuLimit: number; routeLabel: string; summary: string } | { ok: false; code: string; message: string }> {
  if (opts.protocol === "juplend" && opts.vaultId != null && opts.positionId != null) {
    const markets = await listMultiPoolAtomicMarkets().catch(() => []);
    const solPx = markets.find((m) => m.perpSymbol === "SOL")?.priceUsd ?? null;
    return buildJupLendAtomicUnwind({
      wallet: opts.wallet,
      vaultId: opts.vaultId,
      positionId: opts.positionId,
      slippageBps: opts.slippageBps,
      solPriceUsd: solPx,
    });
  }
  if (opts.protocol === "save" && opts.collReserveId && opts.debtReserveId) {
    return buildSaveAtomicUnwind({
      wallet: opts.wallet,
      collReserveId: opts.collReserveId,
      debtReserveId: opts.debtReserveId,
      slippageBps: opts.slippageBps,
    });
  }
  if (opts.protocol === "p0" && opts.collReserveId && opts.debtReserveId) {
    return buildP0AtomicUnwind({
      wallet: opts.wallet,
      collReserveId: opts.collReserveId,
      debtReserveId: opts.debtReserveId,
      accountAddress: opts.accountAddress,
      slippageBps: opts.slippageBps,
    });
  }
  if (!opts.collReserveId || !opts.debtReserveId) {
    return { ok: false, code: "bad-close", message: "Collateral and debt reserve IDs are required." };
  }
  return buildAtomicUnwind({
    wallet: opts.wallet,
    collReserveId: opts.collReserveId,
    debtReserveId: opts.debtReserveId,
    slippageBps: opts.slippageBps,
  });
}

/** Reads active leveraged positions across Jupiter Lend + Save + 0.xyz in parallel. */
export async function readExternalAtomicLendPositions(wallet: string): Promise<VenuePosition[]> {
  const [jupPos, savePos, p0Pos] = await Promise.allSettled([
    readJupLendAtomicPositions(wallet),
    readSaveAtomicPositions(wallet),
    readP0AtomicPositions(wallet),
  ]);
  return [
    ...(jupPos.status === "fulfilled" ? jupPos.value : []),
    ...(savePos.status === "fulfilled" ? savePos.value : []),
    ...(p0Pos.status === "fulfilled" ? p0Pos.value : []),
  ];
}
