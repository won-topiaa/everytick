/**
 * Everytick Virtual Prop-AMM: Zero-Inventory Multi-Venue Perp Split Engine & 8-Point Bundle Security Auditor.
 *
 * Synthesizes real-time liquidity, marginal price impact, venue/builder fees, and carry (funding/borrow) across:
 *   1. Phoenix Perps (on-chain L2 CLOB, synchronous single-slot fill)
 *   2. Jupiter Perps (JLP pool, oracle fill + hourly borrow fee)
 *   3. GMX-Solana (GM pools via gmsol-sdk WASM, signed OI-skew price impact — positive rebate when balancing skew!)
 *
 * Zero platform inventory is held. All trades execute non-custodially from the trader's own Solana wallet.
 * Pure & deterministic — zero network calls or server-only imports so every invariant is exhaustively unit-tested.
 */
import { Transaction, VersionedTransaction } from "@solana/web3.js";
import type { Side, TradeVenue } from "./venuetrade.ts";

export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const LIGHTHOUSE_PROGRAM = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";

export const PHOENIX_PROGRAMS = [
  "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih", // Phoenix Perps core
  "F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W", // Phoenix Flight builder proxy
  "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy",
  "FLameGi7e6q6oDf4osFqQFtFJureWKKpnMFU4JmiRDvF",
  "FLickryJ5sBSyBRj7sSzMnsP93jvPxEqNKjvG49q9CEU",
  "RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj",
] as const;

export const JUPITER_PERPS_PROGRAMS = [
  "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu", // Jupiter Perps
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", // Jupiter v6 swap
  "DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e", // Doves oracle
  "Ed25519SigVerify111111111111111111111111111", // Ed25519 signature check
] as const;

export const GMX_SOLANA_PROGRAMS = [
  "Gmso1uvJnLbawvw7yezdfCDcPydwW2s2iqG3w6MDucLo", // GMX-Solana Store/Core
] as const;

export const VIRTUAL_AMM_ALLOWED_PROGRAMS = new Set<string>([
  SYSTEM_PROGRAM,
  COMPUTE_BUDGET_PROGRAM,
  TOKEN_PROGRAM,
  TOKEN_2022_PROGRAM,
  ATA_PROGRAM,
  MEMO_PROGRAM,
  LIGHTHOUSE_PROGRAM,
  ...PHOENIX_PROGRAMS,
  ...JUPITER_PERPS_PROGRAMS,
  ...GMX_SOLANA_PROGRAMS,
]);

export const MAX_SOLANA_TX_BYTES = 1232;
export const MAX_BUNDLE_LEGS = 5;
export const MAX_JITO_TIP_LAMPORTS = 5_000_000; // 0.005 SOL hard safety ceiling
export const ANTI_SPLIT_MIN_USD = 1.5;
export const ANTI_SPLIT_MIN_BPS = 3.0;

export interface PhoenixDepthInput {
  venue: "phoenix";
  marketId: string;
  mark: number;
  maxLeverage: number;
  minCollateralUsd: number;
  /** Minimum executable notional in USD (1 base lot * mark) */
  minNotionalUsd?: number;
  takerFeeBps: number;
  makerFeeBps?: number;
  platformFeeBps: number;
  /** Annualized funding rate paid by longs (negative = longs receive) */
  fundingYear: number;
  /** Resting L2 levels: [price, baseQty], sorted best-first (bids desc, asks asc) */
  bids: [number, number][];
  asks: [number, number][];
  fixedGasUsd: number;
}

export interface JupiterDepthInput {
  venue: "jupiter";
  marketId: string;
  mark: number;
  maxLeverage: number;
  minCollateralUsd: number;
  minNotionalUsd?: number;
  openFeeBps: number;
  platformFeeBps: number;
  maxPriceImpactBps: number;
  longAvailableUsd: number;
  shortAvailableUsd: number;
  longUtilizationPct: number;
  shortUtilizationPct: number;
  /** Annualized borrow rate fraction per side (always >= 0) */
  borrowYearLong: number;
  borrowYearShort: number;
  fixedGasUsd: number;
}

export interface GmxDepthInput {
  venue: "gmx";
  marketId: string;
  mark: number;
  maxLeverage: number;
  minCollateralUsd: number;
  minNotionalUsd?: number;
  platformFeeBps: number;
  longAvailableUsd: number;
  shortAvailableUsd: number;
  oiLongUsd: number;
  oiShortUsd: number;
  poolLongUsd: number;
  poolShortUsd: number;
  /** Annualized funding rate paid by longs */
  fundingYearLong: number;
  /** Annualized funding rate paid by shorts */
  fundingYearShort: number;
  /** Annualized borrow rate per side */
  borrowYearLong: number;
  borrowYearShort: number;
  fixedGasUsd: number;
}

export type VenueDepthInput = PhoenixDepthInput | JupiterDepthInput | GmxDepthInput;

export interface BookWalkResult {
  filledUsd: number;
  maxAvailableUsd: number;
  avgPrice: number | null;
  worstLevelPrice: number | null;
  impactBps: number;
}

/**
 * Walks actual resting Phoenix L2 orderbook levels.
 * Invariant: NEVER extrapolates past the last resting level; depth beyond maxAvailableUsd is unfillable here.
 * When `limitPrice` is set, levels worse than `limitPrice` are excluded so marketable limits never cross past the limit.
 */
export function walkPhoenixBook(
  levels: [number, number][],
  side: Side,
  sizeUsd: number,
  referenceMid: number,
  limitPrice?: number,
): BookWalkResult {
  if (!(sizeUsd > 0) || !(referenceMid > 0) || !levels.length) {
    return { filledUsd: 0, maxAvailableUsd: 0, avgPrice: null, worstLevelPrice: null, impactBps: 0 };
  }
  const hasLimit = typeof limitPrice === "number" && Number.isFinite(limitPrice) && limitPrice > 0;
  const sorted = levels
    .filter(([p, q]) => {
      if (!(p > 0) || !(q > 0) || !Number.isFinite(p) || !Number.isFinite(q)) return false;
      if (hasLimit) return side === "long" ? p <= limitPrice! + 1e-12 : p >= limitPrice! - 1e-12;
      return true;
    })
    .slice()
    .sort((a, b) => (side === "long" ? a[0] - b[0] : b[0] - a[0]));

  let maxAvailableUsd = 0;
  for (const [p, q] of sorted) maxAvailableUsd += p * q;

  let remUsd = sizeUsd;
  let filledUsd = 0;
  let filledBase = 0;
  let worstLevelPrice: number | null = null;

  for (const [p, q] of sorted) {
    if (remUsd <= 1e-9) break;
    const lvlUsd = p * q;
    const takeUsd = Math.min(remUsd, lvlUsd);
    filledUsd += takeUsd;
    filledBase += takeUsd / p;
    remUsd -= takeUsd;
    worstLevelPrice = p;
  }

  if (filledUsd <= 0 || filledBase <= 0) {
    return { filledUsd: 0, maxAvailableUsd, avgPrice: null, worstLevelPrice: null, impactBps: 0 };
  }
  const avgPrice = filledUsd / filledBase;
  const rawImpact = side === "long" ? (avgPrice / referenceMid - 1) : (1 - avgPrice / referenceMid);
  return {
    filledUsd,
    maxAvailableUsd,
    avgPrice,
    worstLevelPrice,
    impactBps: rawImpact * 10_000,
  };
}

export interface VenueLegCost {
  venue: TradeVenue;
  marketId: string;
  fillable: boolean;
  maxAvailableUsd: number;
  sizeUsd: number;
  estEntry: number;
  /** Signed impact in bps relative to reference mid (negative = price improvement / GMX skew rebate!) */
  impactBps: number;
  slippageUsd: number;
  feeUsd: number;
  carryUsd: number;
  fixedGasUsd: number;
  /** Total all-in execution + carry + fixed gas cost in USD */
  totalCostUsd: number;
  /** True when venue fills synchronously in the landing slot (Phoenix), false for oracle keeper (Jup/GMX) */
  synchronous: boolean;
  /** True when venue offers a positive OI-skew price improvement rebate */
  hasRebate: boolean;
}

export interface EvalVenueOptions {
  orderType?: "market" | "limit";
  limitPrice?: number;
  /** When true, evaluates a non-marketable limit order as a resting order (Phoenix CLOB or GMX LimitIncrease) */
  restingLimit?: boolean;
}

/**
 * Evaluates total all-in USD cost of routing `sizeUsd` to a single venue curve.
 * Includes: slippage/impact (relative to referenceMid) + venue open fee + platform fee + H-hour carry + fixed gas/keeper.
 */
export function evalVenueCost(
  curve: VenueDepthInput,
  side: Side,
  sizeUsd: number,
  referenceMid: number,
  holdHours: number,
  opts?: EvalVenueOptions,
): VenueLegCost {
  const ref = referenceMid > 0 ? referenceMid : curve.mark;
  const hours = Math.max(0, Math.min(168, holdHours));
  const yearFrac = hours / 8760;
  const isLimit = opts?.orderType === "limit" && typeof opts.limitPrice === "number" && opts.limitPrice > 0;
  const lim = isLimit ? opts!.limitPrice! : undefined;
  const restingMode = Boolean(isLimit && opts?.restingLimit);
  const minNotional = curve.minNotionalUsd ?? 0;

  if (curve.venue === "phoenix") {
    const levels = side === "long" ? curve.asks : curve.bids;
    if (restingMode && lim) {
      const maxCap = 5_000_000;
      if (!(sizeUsd > 0) || sizeUsd + 1e-9 < minNotional || sizeUsd > maxCap) {
        return {
          venue: "phoenix", marketId: curve.marketId, fillable: false, maxAvailableUsd: maxCap,
          sizeUsd, estEntry: lim, impactBps: 10_000, slippageUsd: Infinity, feeUsd: 0,
          carryUsd: 0, fixedGasUsd: curve.fixedGasUsd, totalCostUsd: Infinity, synchronous: true, hasRebate: false,
        };
      }
      const makerBps = curve.makerFeeBps ?? 0.5;
      const feeUsd = sizeUsd * (makerBps / 10_000);
      const carryRate = side === "long" ? curve.fundingYear : -curve.fundingYear;
      const carryUsd = sizeUsd * carryRate * yearFrac;
      const relImpactBps = (side === "long" ? (lim / ref - 1) : (1 - lim / ref)) * 10_000;
      return {
        venue: "phoenix", marketId: curve.marketId, fillable: true, maxAvailableUsd: maxCap,
        sizeUsd, estEntry: lim, impactBps: relImpactBps, slippageUsd: 0, feeUsd, carryUsd,
        fixedGasUsd: curve.fixedGasUsd,
        totalCostUsd: feeUsd + carryUsd + curve.fixedGasUsd,
        synchronous: true,
        hasRebate: makerBps <= 0,
      };
    }

    const walk = walkPhoenixBook(levels, side, sizeUsd, ref, lim);
    const maxCap = Math.min(walk.maxAvailableUsd, 5_000_000);
    const fillable = sizeUsd > 0 && sizeUsd + 1e-9 >= minNotional && walk.filledUsd >= sizeUsd * 0.9995 && walk.avgPrice != null;
    if (!fillable || walk.avgPrice == null) {
      return {
        venue: "phoenix", marketId: curve.marketId, fillable: false, maxAvailableUsd: maxCap,
        sizeUsd, estEntry: lim ?? ref, impactBps: 10_000, slippageUsd: Infinity, feeUsd: 0,
        carryUsd: 0, fixedGasUsd: curve.fixedGasUsd, totalCostUsd: Infinity, synchronous: true, hasRebate: false,
      };
    }
    const slippageUsd = sizeUsd * (walk.impactBps / 10_000);
    const feeUsd = sizeUsd * ((curve.takerFeeBps + curve.platformFeeBps) / 10_000);
    // Funding: positive fundingYear means longs pay shorts; shorts receive (-fundingYear)
    const carryRate = side === "long" ? curve.fundingYear : -curve.fundingYear;
    const carryUsd = sizeUsd * carryRate * yearFrac;
    return {
      venue: "phoenix", marketId: curve.marketId, fillable: true, maxAvailableUsd: maxCap,
      sizeUsd, estEntry: walk.avgPrice, impactBps: walk.impactBps, slippageUsd, feeUsd, carryUsd,
      fixedGasUsd: curve.fixedGasUsd,
      totalCostUsd: slippageUsd + feeUsd + carryUsd + curve.fixedGasUsd,
      synchronous: true,
      hasRebate: walk.impactBps < -0.5,
    };
  }

  if (curve.venue === "jupiter") {
    const rawAvail = side === "long" ? curve.longAvailableUsd : curve.shortAvailableUsd;
    const maxCap = restingMode ? 0 : Math.max(0, rawAvail * 0.92); // Jupiter Perps is immediate oracle-fill only
    if (restingMode || !(sizeUsd > 0) || sizeUsd + 1e-9 < minNotional || sizeUsd > maxCap || !(curve.mark > 0)) {
      return {
        venue: "jupiter", marketId: curve.marketId, fillable: false, maxAvailableUsd: maxCap,
        sizeUsd, estEntry: lim ?? (curve.mark || ref), impactBps: 10_000, slippageUsd: Infinity, feeUsd: 0,
        carryUsd: 0, fixedGasUsd: curve.fixedGasUsd, totalCostUsd: Infinity, synchronous: false, hasRebate: false,
      };
    }
    // Convex utilization-weighted JLP price impact model bounded by live maxPriceImpactBps
    const util = Math.max(0, Math.min(100, side === "long" ? curve.longUtilizationPct : curve.shortUtilizationPct)) / 100;
    const depthRatio = maxCap > 0 ? Math.min(1, sizeUsd / maxCap) : 1;
    // Quadratic + linear impact curve calibrated to JLP pool-info parameters
    const poolImpactBps = Math.min(
      curve.maxPriceImpactBps,
      curve.maxPriceImpactBps * (0.18 * depthRatio + 0.82 * depthRatio * depthRatio) * (0.65 + 0.7 * util),
    );
    const oracleGapBps = (side === "long" ? (curve.mark / ref - 1) : (1 - curve.mark / ref)) * 10_000;
    const totalImpactBps = oracleGapBps + poolImpactBps;
    const estEntry = curve.mark * (1 + (side === "long" ? 1 : -1) * (poolImpactBps / 10_000));
    if (lim && (side === "long" ? estEntry > lim + 1e-12 : estEntry < lim - 1e-12)) {
      return {
        venue: "jupiter", marketId: curve.marketId, fillable: false, maxAvailableUsd: 0,
        sizeUsd, estEntry, impactBps: 10_000, slippageUsd: Infinity, feeUsd: 0,
        carryUsd: 0, fixedGasUsd: curve.fixedGasUsd, totalCostUsd: Infinity, synchronous: false, hasRebate: false,
      };
    }
    const slippageUsd = sizeUsd * (totalImpactBps / 10_000);
    const feeUsd = sizeUsd * ((curve.openFeeBps + curve.platformFeeBps) / 10_000);
    const borrowYear = side === "long" ? curve.borrowYearLong : curve.borrowYearShort;
    const carryUsd = sizeUsd * borrowYear * yearFrac;
    return {
      venue: "jupiter", marketId: curve.marketId, fillable: true, maxAvailableUsd: maxCap,
      sizeUsd, estEntry, impactBps: totalImpactBps, slippageUsd, feeUsd, carryUsd,
      fixedGasUsd: curve.fixedGasUsd,
      totalCostUsd: slippageUsd + feeUsd + carryUsd + curve.fixedGasUsd,
      synchronous: false,
      hasRebate: false,
    };
  }

  // GMX-Solana: dynamic OI-skew signed price impact + balancing order fee discount + native on-chain LimitIncrease!
  const rawAvail = side === "long" ? curve.longAvailableUsd : curve.shortAvailableUsd;
  const maxCap = Math.max(0, rawAvail * 0.92);
  if (!(sizeUsd > 0) || sizeUsd + 1e-9 < minNotional || sizeUsd > maxCap || !(curve.mark > 0)) {
    return {
      venue: "gmx", marketId: curve.marketId, fillable: false, maxAvailableUsd: maxCap,
      sizeUsd, estEntry: lim ?? (curve.mark || ref), impactBps: 10_000, slippageUsd: Infinity, feeUsd: 0,
      carryUsd: 0, fixedGasUsd: curve.fixedGasUsd, totalCostUsd: Infinity, synchronous: false, hasRebate: false,
    };
  }

  const oiLong = Math.max(0, curve.oiLongUsd);
  const oiShort = Math.max(0, curve.oiShortUsd);
  const poolDepth = Math.max(100_000, curve.poolLongUsd + curve.poolShortUsd, maxCap * 2);

  // OI imbalance before & after this trade: diff = |OI_long - OI_short|
  const beforeDiff = Math.abs(oiLong - oiShort);
  const nextLong = side === "long" ? oiLong + sizeUsd : oiLong;
  const nextShort = side === "short" ? oiShort + sizeUsd : oiShort;
  const afterDiff = Math.abs(nextLong - nextShort);
  const improvesBalance = afterDiff < beforeDiff;

  // GMX charges 5 bps when improving OI balance, 7 bps when worsening it
  const gmxOrderFeeBps = improvesBalance ? 5 : 7;
  const feeUsd = sizeUsd * ((gmxOrderFeeBps + curve.platformFeeBps) / 10_000);
  const fundingRate = side === "long" ? curve.fundingYearLong : curve.fundingYearShort;
  const borrowRate = side === "long" ? curve.borrowYearLong : curve.borrowYearShort;
  const carryUsd = sizeUsd * (fundingRate + borrowRate) * yearFrac;

  if (restingMode && lim) {
    const relImpactBps = (side === "long" ? (lim / ref - 1) : (1 - lim / ref)) * 10_000;
    return {
      venue: "gmx", marketId: curve.marketId, fillable: true, maxAvailableUsd: maxCap,
      sizeUsd, estEntry: lim, impactBps: relImpactBps, slippageUsd: 0, feeUsd, carryUsd,
      fixedGasUsd: curve.fixedGasUsd,
      totalCostUsd: feeUsd + carryUsd + curve.fixedGasUsd,
      synchronous: false,
      hasRebate: false,
    };
  }

  // GMX quadratic impact formula: delta(diff^2) / (poolDepth^2) scaled to realistic GMX-Solana factor (~55 bps/unit)
  // Negative impact = price improvement rebate when reducing OI imbalance (capped conservatively at -8 bps)
  const scaleFactorBps = 55;
  const normBefore = beforeDiff / poolDepth;
  const normAfter = afterDiff / poolDepth;
  const rawSkewImpactBps = ((normAfter * normAfter - normBefore * normBefore) / Math.max(1e-6, sizeUsd / poolDepth)) * scaleFactorBps;
  const gmxImpactBps = Math.max(-8, Math.min(85, rawSkewImpactBps));

  const oracleGapBps = (side === "long" ? (curve.mark / ref - 1) : (1 - curve.mark / ref)) * 10_000;
  const totalImpactBps = oracleGapBps + gmxImpactBps;
  const estEntry = curve.mark * (1 + (side === "long" ? 1 : -1) * (gmxImpactBps / 10_000));
  if (lim && (side === "long" ? estEntry > lim + 1e-12 : estEntry < lim - 1e-12)) {
    return {
      venue: "gmx", marketId: curve.marketId, fillable: false, maxAvailableUsd: 0,
      sizeUsd, estEntry, impactBps: 10_000, slippageUsd: Infinity, feeUsd: 0,
      carryUsd: 0, fixedGasUsd: curve.fixedGasUsd, totalCostUsd: Infinity, synchronous: false, hasRebate: false,
    };
  }
  const slippageUsd = sizeUsd * (totalImpactBps / 10_000);

  return {
    venue: "gmx", marketId: curve.marketId, fillable: true, maxAvailableUsd: maxCap,
    sizeUsd, estEntry, impactBps: totalImpactBps, slippageUsd, feeUsd, carryUsd,
    fixedGasUsd: curve.fixedGasUsd,
    totalCostUsd: slippageUsd + feeUsd + carryUsd + curve.fixedGasUsd,
    synchronous: false,
    hasRebate: gmxImpactBps < -0.5,
  };
}

export interface VirtualAmmLeg {
  venue: TradeVenue;
  marketId: string;
  share: number;
  sizeUsd: number;
  collateralUsd: number;
  estEntry: number;
  impactBps: number;
  feeUsd: number;
  carryUsd: number;
  fixedGasUsd: number;
  totalCostUsd: number;
  synchronous: boolean;
  hasRebate: boolean;
}

export interface UnifiedDepthBucket {
  price: number;
  phoenixSize: number;
  jupiterSize: number;
  gmxSize: number;
  totalSize: number;
  cumulativeSize: number;
}

export interface VirtualAmmQuote {
  ok: boolean;
  reason?: string;
  symbol: string;
  side: Side;
  orderType?: "market" | "limit";
  limitPrice?: number;
  isRestingLimit?: boolean;
  sizeUsd: number;
  collateralUsd: number;
  leverage: number;
  holdHours: number;
  referenceMid: number;
  legs: VirtualAmmLeg[];
  isSplit: boolean;
  forcedSplit: boolean;
  /** Blended harmonic execution entry price across chosen legs */
  blendedEntry: number;
  /** Best single-venue execution price & cost for honest comparison */
  bestSingleVenue: TradeVenue | null;
  bestSingleEntry: number | null;
  bestSingleCostUsd: number | null;
  /** Worst single-venue execution price among venues that could fill alone */
  worstSingleVenue: TradeVenue | null;
  worstSingleEntry: number | null;
  /** Net USD & bps saved vs best single venue (0 when 1-leg won) */
  savingsVsBestSingleUsd: number;
  savingsVsBestSingleBps: number;
  /** Net USD & bps saved vs worst available single venue */
  savingsVsWorstSingleUsd: number;
  savingsVsWorstSingleBps: number;
  totalCostUsd: number;
  totalFeeUsd: number;
  totalCarryUsd: number;
  totalFixedGasUsd: number;
  totalAvailableUsd: number;
  perVenueAvailableUsd: Partial<Record<TradeVenue, number>>;
  executionMode: "single-sync" | "single-keeper" | "atomic-bundle";
  /** Per-venue standalone evaluations for UI transparency */
  standalone: { venue: TradeVenue; fillable: boolean; maxAvailableUsd: number; estEntry: number | null; totalCostUsd: number | null; impactBps: number | null }[];
}

export interface SolveVirtualAmmInput {
  symbol: string;
  side: Side;
  orderType?: "market" | "limit";
  limitPrice?: number;
  sizeUsd: number;
  leverage: number;
  holdHours?: number;
  venues: VenueDepthInput[];
  /** Override anti-split thresholds (defaults: $1.50 & 3.0 bps) */
  antiSplitMinUsd?: number;
  antiSplitMinBps?: number;
  /** Discretization tranches for convex water-filling (default: 40) */
  tranches?: number;
}

/**
 * Exact 2-Stage Convex Water-Filling Virtual Prop-AMM Split Solver (< 1ms), supporting both Market and Limit orders
 * across ultra-small micro-lots ($0.10+) through multi-venue institutional sizes.
 */
export function solveVirtualAmm(input: SolveVirtualAmmInput): VirtualAmmQuote {
  const { symbol, side, sizeUsd, leverage } = input;
  const orderType = input.orderType === "limit" ? "limit" : "market";
  const limitPrice =
    orderType === "limit" && typeof input.limitPrice === "number" && Number.isFinite(input.limitPrice) && input.limitPrice > 0
      ? input.limitPrice
      : undefined;
  const holdHours = input.holdHours ?? 4;
  const minUsd = input.antiSplitMinUsd ?? ANTI_SPLIT_MIN_USD;
  const minBps = input.antiSplitMinBps ?? ANTI_SPLIT_MIN_BPS;
  const tranches = Math.max(10, Math.min(80, Math.round(input.tranches ?? 40)));
  const collateralUsd = leverage > 0 ? sizeUsd / leverage : 0;

  const eligible = input.venues.filter((v) => v.mark > 0 && leverage <= v.maxLeverage);
  const referenceMid = computeReferenceMid(eligible);

  const empty = (reason: string): VirtualAmmQuote => ({
    ok: false, reason, symbol, side, orderType, limitPrice, isRestingLimit: false, sizeUsd, collateralUsd, leverage, holdHours,
    referenceMid: referenceMid || 0, legs: [], isSplit: false, forcedSplit: false,
    blendedEntry: limitPrice || referenceMid || 0, bestSingleVenue: null, bestSingleEntry: null, bestSingleCostUsd: null,
    worstSingleVenue: null, worstSingleEntry: null, savingsVsBestSingleUsd: 0, savingsVsBestSingleBps: 0,
    savingsVsWorstSingleUsd: 0, savingsVsWorstSingleBps: 0, totalCostUsd: 0, totalFeeUsd: 0,
    totalCarryUsd: 0, totalFixedGasUsd: 0, totalAvailableUsd: 0, perVenueAvailableUsd: {},
    executionMode: "single-sync", standalone: [],
  });

  if (!(sizeUsd > 0) || !Number.isFinite(sizeUsd)) return empty("Enter an order size.");
  if (!(leverage >= 1) || !Number.isFinite(leverage)) return empty("Leverage must be at least 1×.");
  if (orderType === "limit" && !limitPrice) return empty("Enter a limit price.");
  if (!eligible.length || !(referenceMid > 0)) {
    const maxLev = input.venues.reduce((m, v) => Math.max(m, v.maxLeverage), 0);
    return empty(maxLev > 0 && leverage > maxLev
      ? `No venue supports ${leverage}× on ${symbol} (max ${maxLev}×).`
      : `No active perp venues available for ${symbol}.`);
  }

  const runPass = (restingLimit: boolean): VirtualAmmQuote => {
    const evalOpts: EvalVenueOptions | undefined = limitPrice
      ? { orderType: "limit", limitPrice, restingLimit }
      : undefined;

    const perVenueAvailableUsd: Partial<Record<TradeVenue, number>> = {};
    const standaloneCosts = eligible.map((v) => {
      const c = evalVenueCost(v, side, sizeUsd, referenceMid, holdHours, evalOpts);
      perVenueAvailableUsd[v.venue] = c.maxAvailableUsd;
      const meetsColl = collateralUsd + 1e-9 >= v.minCollateralUsd;
      const meetsNotional = sizeUsd + 1e-9 >= (v.minNotionalUsd ?? 0);
      return { curve: v, cost: meetsColl && meetsNotional ? c : { ...c, fillable: false, totalCostUsd: Infinity } };
    });

    const totalAvailableUsd = Object.values(perVenueAvailableUsd).reduce((s, n) => s + (n || 0), 0);
    const standaloneSummary = standaloneCosts.map(({ curve, cost }) => ({
      venue: curve.venue,
      fillable: cost.fillable,
      maxAvailableUsd: cost.maxAvailableUsd,
      estEntry: cost.fillable ? cost.estEntry : null,
      totalCostUsd: cost.fillable ? cost.totalCostUsd : null,
      impactBps: cost.fillable ? cost.impactBps : null,
    }));

    const fillableSingles = standaloneCosts.filter((s) => s.cost.fillable).sort((a, b) => a.cost.totalCostUsd - b.cost.totalCostUsd);
    const bestSingle = fillableSingles[0] || null;
    const worstSingle = fillableSingles[fillableSingles.length - 1] || null;

    if (sizeUsd > totalAvailableUsd * 0.999) {
      return {
        ...empty(
          limitPrice && !restingLimit
            ? "Immediate depth inside limit price is insufficient."
            : `Order exceeds combined 3-venue liquidity ($${Math.floor(totalAvailableUsd).toLocaleString("en-US")} available).`,
        ),
        totalAvailableUsd,
        perVenueAvailableUsd,
        standalone: standaloneSummary,
      };
    }

    // Stage 2: Enumerate multi-venue subsets (skip on resting limit orders so resting order stays cleanly manageable as 1 order)
    let bestSplit: { legs: VenueLegCost[]; totalCostUsd: number } | null = null;
    if (!restingLimit && eligible.length >= 2) {
      const subsets: VenueDepthInput[][] = [];
      const n = eligible.length;
      for (let mask = 1; mask < (1 << n); mask++) {
        const sub: VenueDepthInput[] = [];
        for (let i = 0; i < n; i++) if (mask & (1 << i)) sub.push(eligible[i]);
        if (sub.length >= 2) subsets.push(sub);
      }

      for (const sub of subsets) {
        const subCap = sub.reduce((s, v) => s + (perVenueAvailableUsd[v.venue] || 0), 0);
        if (subCap < sizeUsd * 0.999) continue;

        const minSizes = sub.map((v) => Math.max(v.minCollateralUsd * leverage, v.minNotionalUsd ?? 0));
        const minSum = minSizes.reduce((s, x) => s + x, 0);
        if (minSum > sizeUsd) continue;

        const alloc = sub.map((_, i) => minSizes[i]);
        let badSeed = false;
        for (let i = 0; i < sub.length; i++) {
          if (alloc[i] > (perVenueAvailableUsd[sub[i].venue] || 0)) { badSeed = true; break; }
        }
        if (badSeed) continue;

        const rem = sizeUsd - minSum;
        const dq = rem / tranches;
        if (dq > 1e-6) {
          for (let t = 0; t < tranches; t++) {
            const step = t === tranches - 1 ? sizeUsd - alloc.reduce((s, x) => s + x, 0) : dq;
            if (step <= 1e-6) break;
            let winIdx = -1;
            let winMarginal = Infinity;
            for (let i = 0; i < sub.length; i++) {
              const cap = perVenueAvailableUsd[sub[i].venue] || 0;
              if (alloc[i] + step > cap + 1e-6) continue;
              const c0 = alloc[i] > 0 ? evalVenueCost(sub[i], side, alloc[i], referenceMid, holdHours, evalOpts).totalCostUsd : sub[i].fixedGasUsd;
              const c1 = evalVenueCost(sub[i], side, alloc[i] + step, referenceMid, holdHours, evalOpts).totalCostUsd;
              const marginal = c1 - c0;
              if (marginal < winMarginal) {
                winMarginal = marginal;
                winIdx = i;
              }
            }
            if (winIdx < 0) { badSeed = true; break; }
            alloc[winIdx] += step;
          }
        }
        if (badSeed) continue;

        const legCosts = sub.map((v, i) => evalVenueCost(v, side, alloc[i], referenceMid, holdHours, evalOpts));
        if (legCosts.some((c) => !c.fillable)) continue;
        const totalCostUsd = legCosts.reduce((s, c) => s + c.totalCostUsd, 0);
        if (!bestSplit || totalCostUsd < bestSplit.totalCostUsd) {
          bestSplit = { legs: legCosts, totalCostUsd };
        }
      }
    }

    // Stage 3: Anti-Split Hysteresis Guard
    let chosenLegs: VenueLegCost[] = [];
    let isSplit = false;
    let forcedSplit = false;

    if (!bestSingle) {
      if (!bestSplit) {
        return {
          ...empty("Minimum collateral or depth constraints prevented a valid route."),
          totalAvailableUsd,
          perVenueAvailableUsd,
          standalone: standaloneSummary,
        };
      }
      chosenLegs = bestSplit.legs;
      isSplit = true;
      forcedSplit = true;
    } else if (bestSplit) {
      const saveUsd = bestSingle.cost.totalCostUsd - bestSplit.totalCostUsd;
      const saveBps = (saveUsd / sizeUsd) * 10_000;
      const meetsThreshold = (saveUsd >= minUsd && saveBps >= minBps) || (saveUsd >= 15 && saveBps >= Math.min(minBps, 1.5));
      if (meetsThreshold) {
        chosenLegs = bestSplit.legs;
        isSplit = true;
      } else {
        chosenLegs = [bestSingle.cost];
        isSplit = false;
      }
    } else {
      chosenLegs = [bestSingle.cost];
      isSplit = false;
    }

    chosenLegs.sort((a, b) => b.sizeUsd - a.sizeUsd || (a.synchronous ? -1 : 1));

    const legs: VirtualAmmLeg[] = chosenLegs.map((c) => ({
      venue: c.venue,
      marketId: c.marketId,
      share: c.sizeUsd / sizeUsd,
      sizeUsd: c.sizeUsd,
      collateralUsd: c.sizeUsd / leverage,
      estEntry: c.estEntry,
      impactBps: c.impactBps,
      feeUsd: c.feeUsd,
      carryUsd: c.carryUsd,
      fixedGasUsd: c.fixedGasUsd,
      totalCostUsd: c.totalCostUsd,
      synchronous: c.synchronous,
      hasRebate: c.hasRebate,
    }));

    const baseQty = legs.reduce((s, l) => s + (l.estEntry > 0 ? l.sizeUsd / l.estEntry : 0), 0);
    const blendedEntry = baseQty > 0 ? sizeUsd / baseQty : (limitPrice || referenceMid);
    const totalCostUsd = legs.reduce((s, l) => s + l.totalCostUsd, 0);
    const totalFeeUsd = legs.reduce((s, l) => s + l.feeUsd, 0);
    const totalCarryUsd = legs.reduce((s, l) => s + l.carryUsd, 0);
    const totalFixedGasUsd = legs.reduce((s, l) => s + l.fixedGasUsd, 0);

    const savingsVsBestSingleUsd = bestSingle ? Math.max(0, bestSingle.cost.totalCostUsd - totalCostUsd) : 0;
    const savingsVsBestSingleBps = sizeUsd > 0 ? (savingsVsBestSingleUsd / sizeUsd) * 10_000 : 0;
    const savingsVsWorstSingleUsd = worstSingle ? Math.max(0, worstSingle.cost.totalCostUsd - totalCostUsd) : 0;
    const savingsVsWorstSingleBps = sizeUsd > 0 ? (savingsVsWorstSingleUsd / sizeUsd) * 10_000 : 0;

    const executionMode: VirtualAmmQuote["executionMode"] =
      legs.length > 1 ? "atomic-bundle" : legs[0].synchronous ? "single-sync" : "single-keeper";

    return {
      ok: true,
      symbol,
      side,
      orderType,
      limitPrice,
      isRestingLimit: restingLimit,
      sizeUsd,
      collateralUsd,
      leverage,
      holdHours,
      referenceMid,
      legs,
      isSplit,
      forcedSplit,
      blendedEntry,
      bestSingleVenue: bestSingle?.curve.venue ?? null,
      bestSingleEntry: bestSingle?.cost.estEntry ?? null,
      bestSingleCostUsd: bestSingle?.cost.totalCostUsd ?? null,
      worstSingleVenue: worstSingle?.curve.venue ?? null,
      worstSingleEntry: worstSingle?.cost.estEntry ?? null,
      savingsVsBestSingleUsd,
      savingsVsBestSingleBps,
      savingsVsWorstSingleUsd,
      savingsVsWorstSingleBps,
      totalCostUsd,
      totalFeeUsd,
      totalCarryUsd,
      totalFixedGasUsd,
      totalAvailableUsd,
      perVenueAvailableUsd,
      executionMode,
      standalone: standaloneSummary,
    };
  };

  if (orderType === "limit" && limitPrice) {
    const immediate = runPass(false);
    if (immediate.ok) return immediate;
    return runPass(true);
  }

  return runPass(false);
}

function computeReferenceMid(venues: VenueDepthInput[]): number {
  const marks = venues.map((v) => v.mark).filter((m) => m > 0 && Number.isFinite(m)).sort((a, b) => a - b);
  if (!marks.length) return 0;
  const midIdx = Math.floor(marks.length / 2);
  return marks.length % 2 === 1 ? marks[midIdx] : (marks[midIdx - 1] + marks[midIdx]) / 2;
}

/**
 * Synthesizes a 12-level Virtual Unified Depth Ladder (bids & asks) combining Phoenix L2 book
 * with marginal liquidity from Jupiter JLP and GMX GM pools at progressive bps price bands.
 */
export function buildUnifiedDepthLadder(
  venues: VenueDepthInput[],
  bandsBps = [2, 5, 10, 15, 25, 40, 60, 100],
): { mid: number; bids: UnifiedDepthBucket[]; asks: UnifiedDepthBucket[] } {
  const mid = computeReferenceMid(venues);
  if (!(mid > 0)) return { mid: 0, bids: [], asks: [] };

  const phx = venues.find((v): v is PhoenixDepthInput => v.venue === "phoenix");
  const jup = venues.find((v): v is JupiterDepthInput => v.venue === "jupiter");
  const gmx = venues.find((v): v is GmxDepthInput => v.venue === "gmx");

  const makeSide = (side: Side): UnifiedDepthBucket[] => {
    const dir = side === "long" ? 1 : -1; // asks go above mid (long buys asks), bids go below mid (short sells bids)
    const levels = phx ? (side === "long" ? phx.asks : phx.bids) : [];
    const jupCap = jup ? Math.max(0, (side === "long" ? jup.longAvailableUsd : jup.shortAvailableUsd) * 0.92) : 0;
    const gmxCap = gmx ? Math.max(0, (side === "long" ? gmx.longAvailableUsd : gmx.shortAvailableUsd) * 0.92) : 0;

    let prevPhxUsd = 0;
    let prevJupUsd = 0;
    let prevGmxUsd = 0;
    let cumBase = 0;
    const out: UnifiedDepthBucket[] = [];

    for (const bps of bandsBps) {
      const price = mid * (1 + dir * (bps / 10_000));

      // Phoenix cumulative USD up to this band price
      let phxCumUsd = 0;
      for (const [p, q] of levels) {
        if (side === "long" ? p <= price : p >= price) phxCumUsd += p * q;
      }
      const phxDeltaUsd = Math.max(0, phxCumUsd - prevPhxUsd);
      prevPhxUsd = phxCumUsd;

      // Jupiter pool cumulative USD reachable within `bps` price impact
      const jupShare = jup && jup.maxPriceImpactBps > 0 ? Math.min(1, Math.sqrt(bps / jup.maxPriceImpactBps)) : 0;
      const jupCumUsd = jupCap * jupShare;
      const jupDeltaUsd = Math.max(0, jupCumUsd - prevJupUsd);
      prevJupUsd = jupCumUsd;

      // GMX pool cumulative USD reachable within `bps`
      const gmxShare = gmx ? Math.min(1, Math.sqrt(bps / 85)) : 0;
      const gmxCumUsd = gmxCap * gmxShare;
      const gmxDeltaUsd = Math.max(0, gmxCumUsd - prevGmxUsd);
      prevGmxUsd = gmxCumUsd;

      const phoenixSize = phxDeltaUsd / price;
      const jupiterSize = jupDeltaUsd / price;
      const gmxSize = gmxDeltaUsd / price;
      const totalSize = phoenixSize + jupiterSize + gmxSize;
      cumBase += totalSize;

      out.push({ price, phoenixSize, jupiterSize, gmxSize, totalSize, cumulativeSize: cumBase });
    }
    return out;
  };

  return { mid, asks: makeSide("long"), bids: makeSide("short") };
}

// ── 8-Point Audit-Grade Multi-Leg Bundle Security Verifier ──────────────────────────────────────────────────

export interface AuditLegInput {
  venue: TradeVenue;
  txBase64: string;
  sizeUsd: number;
  entryPrice: number | null;
  worstPrice: number | null;
  submit: "send" | "venue";
  simulatedOk: boolean;
}

export interface BundleAuditInput {
  wallet: string;
  side: Side;
  opening: boolean;
  requestedSizeUsd: number;
  slippageBps: number;
  /** Optional explicit user limit price so marketable limits bounded by `limitPrice` pass worst-price check */
  limitPrice?: number;
  legs: AuditLegInput[];
  jitoTipLamports?: number;
  /** Optional override for SOL price in USD to compute dynamic notional drain ceiling (default: 100) */
  solPriceUsd?: number;
  /** Allow additional verified session key signer on Phoenix leg */
  allowedExtraSigners?: string[];
  /** Allow verified isolated gasless sponsor feePayer when sponsor account is untouched by instructions */
  allowedSponsorPayer?: string | null;
}

export interface BundleAuditCheck {
  id:
    | "program_whitelist"
    | "payer_signer_isolation"
    | "sol_drain_bound"
    | "notional_conservation"
    | "shared_blockhash"
    | "size_and_bundle_bounds"
    | "slippage_bound"
    | "simulation_verified";
  pass: boolean;
  detail: string;
}

export interface BundleAuditResult {
  ok: boolean;
  checks: BundleAuditCheck[];
  totalBytes: number;
  totalSolTransferLamports: number;
  reasons: string[];
}

interface DecodedLegMeta {
  bytes: number;
  feePayer: string;
  numRequiredSignatures: number;
  signers: string[];
  recentBlockhash: string;
  programs: string[];
  /** Sum of SystemProgram.transfer lamports where `from === wallet` */
  walletSolOutLamports: number;
}

function inspectSerializedTx(b64: string, wallet: string): DecodedLegMeta | null {
  const raw = Buffer.from(b64, "base64");
  if (!raw.length) return null;

  // Try legacy Transaction first, then VersionedTransaction (v0)
  try {
    const tx = Transaction.from(raw);
    const msg = tx.compileMessage();
    const keys = msg.accountKeys.map((k) => k.toBase58());
    const feePayer = keys[0] || "";
    const numRequiredSignatures = msg.header.numRequiredSignatures;
    const signers = keys.slice(0, numRequiredSignatures);
    const programs = tx.instructions.map((ix) => ix.programId.toBase58());
    let walletSolOutLamports = 0;
    for (const ix of tx.instructions) {
      if (ix.programId.toBase58() === SYSTEM_PROGRAM && ix.data.length >= 12) {
        const tag = ix.data.readUInt32LE(0);
        if (tag === 2 && ix.keys[0]?.pubkey.toBase58() === wallet) {
          walletSolOutLamports += Number(ix.data.readBigUInt64LE(4));
        }
      }
    }
    return {
      bytes: raw.length,
      feePayer,
      numRequiredSignatures,
      signers,
      recentBlockhash: tx.recentBlockhash || "",
      programs,
      walletSolOutLamports,
    };
  } catch { /* fall through to VersionedTransaction */ }

  try {
    const vtx = VersionedTransaction.deserialize(raw);
    const msg = vtx.message;
    const staticKeys = msg.staticAccountKeys.map((k) => k.toBase58());
    const feePayer = staticKeys[0] || "";
    const numRequiredSignatures = msg.header.numRequiredSignatures;
    const signers = staticKeys.slice(0, numRequiredSignatures);
    const programs = msg.compiledInstructions.map((ix) => staticKeys[ix.programIdIndex] || "?");
    let walletSolOutLamports = 0;
    for (const ix of msg.compiledInstructions) {
      const prog = staticKeys[ix.programIdIndex];
      if (prog === SYSTEM_PROGRAM && ix.data.length >= 12) {
        const buf = Buffer.from(ix.data);
        const tag = buf.readUInt32LE(0);
        const fromKey = staticKeys[ix.accountKeyIndexes[0]];
        if (tag === 2 && fromKey === wallet) {
          walletSolOutLamports += Number(buf.readBigUInt64LE(4));
        }
      }
    }
    return {
      bytes: raw.length,
      feePayer,
      numRequiredSignatures,
      signers,
      recentBlockhash: msg.recentBlockhash || "",
      programs,
      walletSolOutLamports,
    };
  } catch {
    return null;
  }
}

/**
 * Mandatory 8-point audit gate run on EVERY multi-leg (and single-leg) Virtual Prop-AMM build before
 * returning unsigned bytes to the client wallet. Rejects any discrepancy deterministically.
 */
export function auditVirtualAmmBundle(input: BundleAuditInput): BundleAuditResult {
  const checks: BundleAuditCheck[] = [];
  const solUsd = input.solPriceUsd && input.solPriceUsd > 0 ? input.solPriceUsd : 100;
  const extraSigners = new Set(input.allowedExtraSigners || []);
  if (input.allowedSponsorPayer) extraSigners.add(input.allowedSponsorPayer);
  const tip = Math.max(0, Math.round(input.jitoTipLamports ?? 0));

  const decoded: (DecodedLegMeta | null)[] = input.legs.map((l) => inspectSerializedTx(l.txBase64, input.wallet));
  const parseFail = decoded.some((d) => !d);
  const totalBytes = decoded.reduce((s, d) => s + (d?.bytes || 0), 0);
  const totalSolTransferLamports = decoded.reduce((s, d) => s + (d?.walletSolOutLamports || 0), 0) + tip;

  // 1. Program whitelist
  const roguePrograms: string[] = [];
  decoded.forEach((d, i) => {
    if (!d) { roguePrograms.push(`leg[${i}]:unparseable`); return; }
    if (!d.programs.length) roguePrograms.push(`leg[${i}]:empty`);
    for (const p of d.programs) {
      if (!VIRTUAL_AMM_ALLOWED_PROGRAMS.has(p)) roguePrograms.push(`leg[${i}]:${p}`);
    }
  });
  checks.push({
    id: "program_whitelist",
    pass: !parseFail && roguePrograms.length === 0,
    detail: roguePrograms.length ? `Blocked unknown programs: ${roguePrograms.join(", ")}` : "All instructions strictly within verified program whitelist",
  });

  // 2. Payer & signer isolation
  const signerErrors: string[] = [];
  decoded.forEach((d, i) => {
    const leg = input.legs[i];
    if (!d) { signerErrors.push(`leg[${i}]:unparseable`); return; }
    const validPayer = d.feePayer === input.wallet || (Boolean(input.allowedSponsorPayer) && d.feePayer === input.allowedSponsorPayer);
    if (!validPayer) signerErrors.push(`leg[${i}]:feePayer=${d.feePayer}`);
    if (leg.submit === "send") {
      const unknownSigners = d.signers.filter((s) => s !== input.wallet && !extraSigners.has(s));
      if (unknownSigners.length > 0) signerErrors.push(`leg[${i}]:unexpectedSigners=${unknownSigners.join(",")}`);
    }
  });
  checks.push({
    id: "payer_signer_isolation",
    pass: !parseFail && signerErrors.length === 0,
    detail: signerErrors.length ? signerErrors.join("; ") : "Wallet is sole required feePayer across all legs",
  });

  // 3. No unauthorized SOL drain across legs (keeper execution + platform fees + tips bounded)
  const dynamicCapLamports = Math.max(25_000_000, Math.ceil(((input.requestedSizeUsd * 0.005) / solUsd) * 1e9));
  const solOk = !parseFail && totalSolTransferLamports <= dynamicCapLamports;
  checks.push({
    id: "sol_drain_bound",
    pass: solOk,
    detail: solOk
      ? `Total wallet SOL transfers ${(totalSolTransferLamports / 1e9).toFixed(5)} SOL <= cap ${(dynamicCapLamports / 1e9).toFixed(5)} SOL`
      : `Wallet SOL transfer ${(totalSolTransferLamports / 1e9).toFixed(5)} SOL exceeds safety cap ${(dynamicCapLamports / 1e9).toFixed(5)} SOL`,
  });

  // 4. Notional conservation (±3.5% tolerance, or ±$0.25 cent-rounding cushion on sub-$8 micro orders)
  const builtNotional = input.legs.reduce((s, l) => s + (Number.isFinite(l.sizeUsd) ? l.sizeUsd : 0), 0);
  const absDelta = Math.abs(builtNotional - input.requestedSizeUsd);
  const diffRatio = input.requestedSizeUsd > 0 ? absDelta / input.requestedSizeUsd : 1;
  const microOk = input.requestedSizeUsd > 0 && input.requestedSizeUsd < 8 && absDelta <= 0.25 && diffRatio <= 0.25;
  const notionalOk = input.legs.length > 0 && builtNotional > 0 && (diffRatio <= 0.035 || microOk);
  checks.push({
    id: "notional_conservation",
    pass: notionalOk,
    detail: notionalOk
      ? `Built notional $${builtNotional.toFixed(2)} matches target $${input.requestedSizeUsd.toFixed(2)} (${(diffRatio * 100).toFixed(2)}% delta)`
      : `Built notional $${builtNotional.toFixed(2)} diverges from target $${input.requestedSizeUsd.toFixed(2)} (${(diffRatio * 100).toFixed(2)}%)`,
  });

  // 5. Shared blockhash freshness for multi-leg bundles
  const sendHashes = decoded
    .map((d, i) => (input.legs[i].submit === "send" && d ? d.recentBlockhash : null))
    .filter((h): h is string => !!h);
  const uniqueHashes = new Set(sendHashes);
  const hashOk = !parseFail && sendHashes.length > 0 && (input.legs.length <= 1 || uniqueHashes.size <= 1);
  checks.push({
    id: "shared_blockhash",
    pass: hashOk,
    detail: hashOk
      ? `All ${sendHashes.length} sendable leg(s) share a single fresh blockhash`
      : `Mismatched blockhashes across legs (${uniqueHashes.size} distinct)`,
  });

  // 6. Hard size & Jito bundle limits
  const oversized = decoded.filter((d) => !d || d.bytes > MAX_SOLANA_TX_BYTES).length;
  const boundsOk =
    !parseFail &&
    input.legs.length >= 1 &&
    input.legs.length <= MAX_BUNDLE_LEGS &&
    oversized === 0 &&
    tip <= MAX_JITO_TIP_LAMPORTS;
  checks.push({
    id: "size_and_bundle_bounds",
    pass: boundsOk,
    detail: boundsOk
      ? `${input.legs.length} leg(s), max ${Math.max(0, ...decoded.map((d) => d?.bytes || 0))} B <= 1232 B, tip ${tip} lamports`
      : `Bundle bounds violated (legs=${input.legs.length}, oversized=${oversized}, tip=${tip})`,
  });

  // 7. Worst-price slippage bound (+30 bps bounded keeper cushion max, or explicit user limitPrice bound)
  const maxAllowedBps = Math.max(10, Math.min(1000, input.slippageBps)) + 30;
  const slipBad: string[] = [];
  const buying = (input.side === "long") === input.opening;
  input.legs.forEach((l, i) => {
    if (l.entryPrice && l.entryPrice > 0 && l.worstPrice && l.worstPrice > 0) {
      if (input.limitPrice && input.limitPrice > 0) {
        const withinExplicitLimit = buying
          ? l.worstPrice <= input.limitPrice * (1 + maxAllowedBps / 10_000)
          : l.worstPrice >= input.limitPrice * (1 - maxAllowedBps / 10_000);
        if (withinExplicitLimit) return;
      }
      const slipBps = buying
        ? ((l.worstPrice / l.entryPrice) - 1) * 10_000
        : (1 - (l.worstPrice / l.entryPrice)) * 10_000;
      if (slipBps > maxAllowedBps + 0.5 || slipBps < -50) {
        slipBad.push(`leg[${i}]:${slipBps.toFixed(1)}bps`);
      }
    }
  });
  checks.push({
    id: "slippage_bound",
    pass: slipBad.length === 0,
    detail: slipBad.length ? `Slippage outside cap (${maxAllowedBps} bps): ${slipBad.join(", ")}` : `All leg price limits within ${maxAllowedBps} bps bound`,
  });

  // 8. Mandatory pre-sign simulation verification
  const unsimulated = input.legs.filter((l) => !l.simulatedOk).length;
  checks.push({
    id: "simulation_verified",
    pass: unsimulated === 0 && input.legs.length > 0,
    detail: unsimulated === 0 ? "All legs verified via pre-sign on-chain simulation" : `${unsimulated} leg(s) failed or skipped simulation`,
  });

  const reasons = checks.filter((c) => !c.pass).map((c) => `${c.id}: ${c.detail}`);
  return {
    ok: reasons.length === 0,
    checks,
    totalBytes,
    totalSolTransferLamports,
    reasons,
  };
}
