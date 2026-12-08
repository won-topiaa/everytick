/**
 * Consolidated Meta-Position model across Phoenix Perps, Jupiter Perps, and GMX-Solana.
 *
 * Groups open positions sharing (canon(symbol), side) into a single CEX-style Meta-Position while preserving
 * strict cross-venue liquidation safety:
 *   - NEVER average liquidation prices across independent margin engines.
 *   - Main row displays Nearest Liq = max(liq_i) for Long, min(liq_i) for Short.
 *   - Dust-free partial close planner automatically folds legs whose residual collateral would drop below
 *     the venue's minimum collateral threshold ($1 PHX, $2 GMX, $10 JUP) into a clean full close.
 */
import { canon } from "./venues.ts";
import type { Side, TradeVenue, VenuePosition } from "./venuetrade.ts";

export interface PhoenixPosLike {
  /** the leverage set when it was opened, when known */
  setLev?: number | null;
  symbol: string;
  sub: number;
  isolated: boolean;
  side: Side;
  size: number;
  entry: number;
  mark: number | null;
  value: number | null;
  held: number | null;
  pnl: number | null;
  liq: number | null;
  lev: number | null;
}

export interface MetaLeg {
  venue: TradeVenue;
  /** Phoenix: "symbol:sub", Jupiter/GMX: on-chain position pubkey */
  id: string;
  market: string;
  symbol: string;
  side: Side;
  sizeUsd: number;
  /** Signed base size (only present for Phoenix) */
  baseSize?: number;
  subaccount?: number;
  isolated?: boolean;
  collateralUsd: number | null;
  entry: number | null;
  mark: number | null;
  liq: number | null;
  pnlUsd: number | null;
  leverage: number | null;
  /** a Phoenix position's leverage as set when it was opened (features/perps/setleverage.ts) */
  setLeverage?: number | null;
}

export interface MetaPosition {
  key: string;
  symbol: string;
  side: Side;
  legs: MetaLeg[];
  venues: TradeVenue[];
  totalSizeUsd: number;
  totalCollateralUsd: number | null;
  totalPnlUsd: number | null;
  roePct: number | null;
  /** Harmonic size-weighted average entry: sum(S_i) / sum(S_i / E_i) */
  vwapEntry: number | null;
  mark: number | null;
  effectiveLeverage: number | null;
  /** Safety invariant: worst (closest-to-mark) liquidation price across all legs — NEVER averaged */
  nearestLiq: number | null;
  nearestLiqVenue: TradeVenue | null;
  nearestLiqDistPct: number | null;
}

export const VENUE_MIN_COLLATERAL_USD: Record<TradeVenue, number> = {
  phoenix: 1,
  gmx: 2,
  jupiter: 10,
};

/**
 * Consolidates Phoenix + Jupiter + GMX positions sharing the same canonical symbol and side.
 * Single-leg positions are still returned as 1-leg MetaPositions for uniform rendering, while
 * multi-venue positions (`legs.length >= 2`) unlock the expandable Meta-Position + 1-click multi-leg close UX.
 */
export function consolidateMetaPositions(
  phoenix: PhoenixPosLike[],
  external: VenuePosition[],
): MetaPosition[] {
  const groups = new Map<string, MetaLeg[]>();

  for (const p of phoenix) {
    const absSize = Math.abs(p.size);
    if (!(absSize > 0)) continue;
    const refPx = p.mark && p.mark > 0 ? p.mark : p.entry;
    const sizeUsd = p.value != null && p.value > 0 ? p.value : absSize * refPx;
    if (!(sizeUsd > 0)) continue;
    const sym = canon(p.symbol);
    const key = sym + ":" + p.side;
    const leg: MetaLeg = {
      venue: "phoenix",
      id: p.symbol + ":" + p.sub,
      market: p.symbol,
      symbol: sym,
      side: p.side,
      sizeUsd,
      baseSize: absSize,
      subaccount: p.sub,
      isolated: p.isolated,
      collateralUsd: p.held,
      entry: p.entry > 0 ? p.entry : null,
      mark: p.mark && p.mark > 0 ? p.mark : null,
      liq: p.liq != null && p.liq > 0 ? p.liq : null,
      pnlUsd: p.pnl,
      leverage: p.lev,
      setLeverage: p.setLev ?? null,
    };
    const list = groups.get(key);
    if (list) list.push(leg);
    else groups.set(key, [leg]);
  }

  for (const p of external) {
    if (!(p.sizeUsd > 0)) continue;
    const sym = canon(p.symbol);
    const key = sym + ":" + p.side;
    const leg: MetaLeg = {
      venue: p.venue,
      id: p.id,
      market: p.market,
      symbol: sym,
      side: p.side,
      sizeUsd: p.sizeUsd,
      collateralUsd: p.collateralUsd,
      entry: p.entry != null && p.entry > 0 ? p.entry : null,
      mark: p.mark != null && p.mark > 0 ? p.mark : null,
      liq: p.liq != null && p.liq > 0 ? p.liq : null,
      pnlUsd: p.pnlUsd,
      leverage: p.leverage,
    };
    const list = groups.get(key);
    if (list) list.push(leg);
    else groups.set(key, [leg]);
  }

  const out: MetaPosition[] = [];
  for (const [key, legs] of groups) {
    legs.sort((a, b) => b.sizeUsd - a.sizeUsd);
    const totalSizeUsd = legs.reduce((s, l) => s + l.sizeUsd, 0);

    // Harmonic VWAP entry: sum(S_i) / sum(S_i / E_i)
    let pricedNotional = 0;
    let baseQtySum = 0;
    for (const l of legs) {
      if (l.entry != null && l.entry > 0) {
        pricedNotional += l.sizeUsd;
        baseQtySum += l.sizeUsd / l.entry;
      }
    }
    const vwapEntry = baseQtySum > 0 ? pricedNotional / baseQtySum : null;

    // Mark: size-weighted average of live marks
    let markWeight = 0;
    let markSum = 0;
    for (const l of legs) {
      if (l.mark != null && l.mark > 0) {
        markWeight += l.sizeUsd;
        markSum += l.mark * l.sizeUsd;
      }
    }
    const mark = markWeight > 0 ? markSum / markWeight : null;

    // Collateral & PnL
    const hasAllColl = legs.every((l) => l.collateralUsd != null && l.collateralUsd > 0);
    const anyColl = legs.some((l) => l.collateralUsd != null && l.collateralUsd > 0);
    const totalCollateralUsd = anyColl
      ? legs.reduce((s, l) => s + (l.collateralUsd && l.collateralUsd > 0 ? l.collateralUsd : 0), 0)
      : null;

    const anyPnl = legs.some((l) => l.pnlUsd != null);
    const totalPnlUsd = anyPnl ? legs.reduce((s, l) => s + (l.pnlUsd ?? 0), 0) : null;
    const roePct =
      totalPnlUsd != null && totalCollateralUsd != null && totalCollateralUsd > 0
        ? (totalPnlUsd / totalCollateralUsd) * 100
        : null;
    // one Phoenix position alone shows the leverage it was set to (features/perps/setleverage.ts); a combination, the ratio
    const effectiveLeverage =
      legs.length === 1 && legs[0].setLeverage != null ? legs[0].setLeverage
      : hasAllColl && totalCollateralUsd && totalCollateralUsd > 0
        ? totalSizeUsd / totalCollateralUsd
        : null;

    // Nearest Liquidation Invariant: max(liq) for Long, min(liq) for Short
    const side = legs[0].side;
    let nearestLiq: number | null = null;
    let nearestLiqVenue: TradeVenue | null = null;
    for (const l of legs) {
      if (l.liq == null || !(l.liq > 0)) continue;
      if (
        nearestLiq == null ||
        (side === "long" ? l.liq > nearestLiq : l.liq < nearestLiq)
      ) {
        nearestLiq = l.liq;
        nearestLiqVenue = l.venue;
      }
    }
    const nearestLiqDistPct =
      nearestLiq != null && mark != null && mark > 0
        ? (Math.abs(mark - nearestLiq) / mark) * 100
        : null;

    const venues = [...new Set(legs.map((l) => l.venue))];
    out.push({
      key,
      symbol: legs[0].symbol,
      side,
      legs,
      venues,
      totalSizeUsd,
      totalCollateralUsd,
      totalPnlUsd,
      roePct,
      vwapEntry,
      mark,
      effectiveLeverage,
      nearestLiq,
      nearestLiqVenue,
      nearestLiqDistPct,
    });
  }

  return out.sort((a, b) => b.totalSizeUsd - a.totalSizeUsd);
}

export interface MetaCloseLegPlan {
  leg: MetaLeg;
  closeFraction: number;
  closeSizeUsd: number;
  entirePosition: boolean;
  /** True when dust-free guard folded a tiny residual into a clean 100% close */
  foldedDust: boolean;
}

/**
 * Dust-Free Partial Unwind Planner:
 * Splits a requested close fraction (0 < f <= 1) across all legs of a Meta-Position.
 * If closing `f` of a leg would leave its remaining collateral below the venue's minimum collateral
 * ($1 PHX / $2 GMX / $10 JUP), that leg is cleanly closed 100% and the excess is absorbed by reducing
 * the close amount on remaining deeper legs so total closed notional stays exact.
 */
export function planMetaClose(meta: MetaPosition, fraction: number): MetaCloseLegPlan[] {
  const f = Math.max(0.01, Math.min(1, Number(fraction) || 1));
  if (!meta.legs.length) return [];
  if (f >= 0.995) {
    return meta.legs.map((leg) => ({
      leg,
      closeFraction: 1,
      closeSizeUsd: leg.sizeUsd,
      entirePosition: true,
      foldedDust: false,
    }));
  }

  const targetTotalUsd = meta.totalSizeUsd * f;
  // Pass 1: identify legs whose residual collateral after closing f would fall below venue minimum
  const plans: MetaCloseLegPlan[] = meta.legs.map((leg) => {
    const minColl = VENUE_MIN_COLLATERAL_USD[leg.venue];
    const estColl =
      leg.collateralUsd != null && leg.collateralUsd > 0
        ? leg.collateralUsd
        : leg.leverage && leg.leverage > 0
          ? leg.sizeUsd / leg.leverage
          : leg.sizeUsd / 5;
    const remColl = estColl * (1 - f);
    if (remColl < minColl * 1.05) {
      return {
        leg,
        closeFraction: 1,
        closeSizeUsd: leg.sizeUsd,
        entirePosition: true,
        foldedDust: true,
      };
    }
    return {
      leg,
      closeFraction: f,
      closeSizeUsd: leg.sizeUsd * f,
      entirePosition: false,
      foldedDust: false,
    };
  });

  // Pass 2: if folding dust legs over-closed relative to targetTotalUsd, trim the flexible legs
  const lockedUsd = plans.filter((p) => p.entirePosition).reduce((s, p) => s + p.closeSizeUsd, 0);
  const flex = plans.filter((p) => !p.entirePosition);
  if (flex.length && lockedUsd > 0) {
    const remainingTarget = Math.max(0, targetTotalUsd - lockedUsd);
    const flexTotal = flex.reduce((s, p) => s + p.leg.sizeUsd, 0);
    if (flexTotal > 0) {
      const nextFrac = Math.max(0, Math.min(1, remainingTarget / flexTotal));
      for (const p of flex) {
        if (nextFrac < 0.01) {
          p.closeFraction = 0;
          p.closeSizeUsd = 0;
        } else {
          p.closeFraction = nextFrac;
          p.closeSizeUsd = p.leg.sizeUsd * nextFrac;
          p.entirePosition = nextFrac >= 0.995;
        }
      }
    }
  }

  return plans.filter((p) => p.closeSizeUsd > 0.01);
}
