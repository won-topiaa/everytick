import type { CollateralAsset } from "../server/collateral-assets";
import {
  ORDER_SOL_KEEP,
  USDC_MINT,
  USDG_MINT,
  isSolCollateral,
  isUsdcCollateral,
  walletCollateral,
  type FundingWallet,
} from "./orderfunding.ts";

const CANDIDATE_STOPS = [1, 2, 3, 5, 10, 15, 20, 25, 30, 50, 75, 100];
const DEFAULT_USDC_ASSET: CollateralAsset = {
  id: "USDC",
  symbol: "USDC",
  decimals: 6,
  assetIndex: 0,
  active: true,
  marketIndex: null,
  minDiscountBps: 0,
  maxDiscountBps: 0,
  globalCap: "0",
};
const DEFAULT_SOL_ASSET: CollateralAsset = {
  id: "SOL",
  symbol: "SOL",
  decimals: 9,
  assetIndex: 1,
  active: true,
  marketIndex: 0,
  minDiscountBps: 2000,
  maxDiscountBps: 2000,
  globalCap: "0",
};

/**
 * Clean CEX leverage tick marks starting at `minLev` (left edge, 0%) and ending at `maxLev` (right edge, 100%).
 * For a 25x market: [1, 2, 3, 5, 10, 20, 25].
 */
export function leverageStops(maxLev: number, minLev = 1): number[] {
  const hi = Math.max(minLev, Math.floor(maxLev * 10) / 10);
  const lo = Math.min(minLev, hi);
  if (hi <= lo) return [lo];

  let picks: number[];
  if (hi <= 5) {
    picks = [lo, 2, 3, 4, hi];
  } else if (hi <= 10) {
    picks = [lo, 2, 3, 5, 7, hi];
  } else if (hi <= 20) {
    picks = [lo, 2, 3, 5, 10, 15, hi];
  } else if (hi <= 25) {
    picks = [lo, 2, 3, 5, 10, 20, hi];
  } else if (hi <= 50) {
    picks = [lo, 2, 5, 10, 20, 35, hi];
  } else {
    picks = [lo, 5, 10, 20, 50, 75, hi];
  }

  const unique: number[] = [];
  for (const raw of picks) {
    const v = raw < lo ? lo : raw > hi ? hi : raw;
    if (!unique.some((x) => Math.abs(x - v) < 0.05)) unique.push(v);
  }
  if (unique[0] !== lo) unique.unshift(lo);
  if (unique[unique.length - 1] !== hi) unique.push(hi);
  void CANDIDATE_STOPS;
  return unique.sort((a, b) => a - b);
}

/**
 * Piecewise-linear fraction in [0, 1] along `stops` so `lev === stops[i]` lands at exact fraction `i / (n - 1)`.
 */
export function levStopFraction(lev: number, stops: readonly number[]): number {
  if (stops.length <= 1) return 0;
  const clamped = Math.max(stops[0], Math.min(stops[stops.length - 1], lev));
  const segs = stops.length - 1;
  for (let i = 0; i < segs; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (clamped <= b || i === segs - 1) {
      const span = b - a;
      const local = span > 0 ? (clamped - a) / span : 0;
      return Math.max(0, Math.min(1, (i + local) / segs));
    }
  }
  return 1;
}

export function levToSliderPos(lev: number, stops: readonly number[]): number {
  return Math.round(levStopFraction(lev, stops) * 1000);
}

/**
 * Inverse piecewise-linear mapping from slider [0..1000] back to leverage, snapping cleanly to tick stops
 * when dragged onto a tick mark.
 */
export function sliderPosToLev(pos: number, stops: readonly number[], step = 1): number {
  if (!stops.length) return 1;
  if (stops.length === 1) return stops[0];
  const f = Math.max(0, Math.min(1, pos / 1000));
  const segs = stops.length - 1;
  const scaled = f * segs;
  const nearestStopIdx = Math.round(scaled);
  if (Math.abs(scaled - nearestStopIdx) <= 0.035) {
    return stops[nearestStopIdx];
  }
  const idx = Math.min(segs - 1, Math.floor(scaled));
  const local = scaled - idx;
  const raw = stops[idx] + local * (stops[idx + 1] - stops[idx]);
  const snapped = step > 0 ? Math.round(raw / step) * step : raw;
  const fixed = Number(snapped.toFixed(2));
  return Math.max(stops[0], Math.min(stops[segs], fixed));
}

export interface WalletCollateralItem {
  asset: CollateralAsset;
  credit: number;
  value: number;
  rawUnits: number;
  marketUsd: number;
}

export interface UnifiedCollateral {
  options: WalletCollateralItem[];
  bestWallet: WalletCollateralItem | null;
  secondaryWallet: WalletCollateralItem | null;
  walletPowerUsd: number;
  walletRawUsd: number;
  walletUsdc: number;
  walletSol: number;
  walletSolUsd: number;
  solPriceUsd: number;
  walletSummary: string | null;
}

/**
 * Reads wallet collateral across BOTH USDC and SOL immediately (even before /api/live/collateral finishes),
 * values SOL with live fallback mark when `wallet.solUsd` is missing, and never lets dust USDC hide SOL balance.
 */
export function resolveUnifiedCollateral(opts: {
  margin: "cross" | "isolated";
  wallet: FundingWallet | null;
  registryAssets?: CollateralAsset[] | null;
  solMarkUsd?: number | null;
  shortfall?: number;
}): UnifiedCollateral {
  const { margin, wallet, solMarkUsd = null, shortfall = 0 } = opts;
  const reg = opts.registryAssets && opts.registryAssets.length > 0 ? opts.registryAssets : [DEFAULT_USDC_ASSET, DEFAULT_SOL_ASSET];

  const baseAssets: CollateralAsset[] = [...reg];
  if (!baseAssets.some((a) => isUsdcCollateral(a))) baseAssets.unshift(DEFAULT_USDC_ASSET);
  if (margin === "cross" && !baseAssets.some((a) => isSolCollateral(a))) {
    baseAssets.push(DEFAULT_SOL_ASSET);
  }
  const allowed = baseAssets.filter((a) => margin === "cross" || isUsdcCollateral(a));

  const inferredSolPrice =
    wallet && wallet.sol > 0 && wallet.solUsd != null && wallet.solUsd > 0
      ? wallet.solUsd / wallet.sol
      : solMarkUsd && solMarkUsd > 0
        ? solMarkUsd
        : 0;

  const enrichedWallet: FundingWallet | null = wallet
    ? {
        ...wallet,
        solUsd:
          wallet.solUsd != null && wallet.solUsd > 0
            ? wallet.solUsd
            : wallet.sol > 0 && inferredSolPrice > 0
              ? wallet.sol * inferredSolPrice
              : wallet.solUsd,
      }
    : null;

  const options: WalletCollateralItem[] = allowed.map((asset) => {
    const base = walletCollateral(asset, enrichedWallet);
    let rawUnits = 0;
    let marketUsd = 0;
    if (isUsdcCollateral(asset)) {
      const usdcRow = enrichedWallet?.rows.find((r) => r.mint === USDC_MINT);
      const usdgRow = enrichedWallet?.rows.find((r) => r.mint === USDG_MINT);
      const usdcBal = Math.max(0, enrichedWallet?.phoenixUsdc ?? 0, usdcRow?.amount ?? 0);
      const usdgBal = Math.max(0, usdgRow?.amount ?? 0);
      rawUnits = usdcBal + usdgBal;
      marketUsd = rawUnits;
    } else if (isSolCollateral(asset)) {
      rawUnits = Math.max(0, (enrichedWallet?.sol ?? 0) - ORDER_SOL_KEEP);
      marketUsd = rawUnits * inferredSolPrice;
    } else {
      const row = enrichedWallet?.rows.find((r) => r.mint === asset.id);
      rawUnits = Math.max(0, row?.amount ?? 0);
      marketUsd = Math.max(0, row?.usd ?? 0);
    }
    return { ...base, rawUnits, marketUsd };
  });

  const positive = [...options].filter((o) => o.value > 0.005).sort((a, b) => b.value - a.value);
  const usdcOpt = options.find((o) => isUsdcCollateral(o.asset)) ?? null;
  const solOpt = options.find((o) => isSolCollateral(o.asset)) ?? null;

  let bestWallet: WalletCollateralItem | null = null;
  if (shortfall > 0.005) {
    bestWallet =
      (usdcOpt && usdcOpt.value >= shortfall ? usdcOpt : null) ??
      positive.find((o) => o.value >= shortfall) ??
      positive[0] ??
      usdcOpt;
  } else {
    // Before an order size is entered, always lead with the wallet's largest real collateral (never $0.25 dust over SOL!)
    bestWallet = positive[0] ?? usdcOpt;
  }

  const secondaryWallet =
    margin === "cross" && bestWallet
      ? positive.find((o) => o.asset.id !== bestWallet!.asset.id && o.value >= 1) ?? null
      : null;

  const walletPowerUsd = (bestWallet?.value ?? 0) + (secondaryWallet?.value ?? 0);
  const walletUsdc = usdcOpt?.rawUnits ?? 0;
  const walletSol = solOpt?.rawUnits ?? Math.max(0, (enrichedWallet?.sol ?? 0) - ORDER_SOL_KEEP);
  const walletSolUsd = walletSol * inferredSolPrice;
  const walletRawUsd = walletUsdc + (margin === "cross" ? walletSolUsd : 0);

  const parts: string[] = [];
  if (walletUsdc >= 0.01) parts.push(`$${walletUsdc.toFixed(2)} USDC`);
  if (margin === "cross" && walletSol >= 0.005) {
    parts.push(`${walletSol.toFixed(walletSol >= 10 ? 2 : 3)} SOL` + (walletSolUsd >= 0.5 ? ` ($${walletSolUsd.toFixed(2)})` : ""));
  }

  return {
    options,
    bestWallet,
    secondaryWallet,
    walletPowerUsd,
    walletRawUsd,
    walletUsdc,
    walletSol,
    walletSolUsd,
    solPriceUsd: inferredSolPrice,
    walletSummary: parts.length ? parts.join(" + ") : null,
  };
}

/**
 * Computes CEX max base quantity strictly using the trader's selected `leverage` (never overriding 3x with 25x!),
 * while accounting for CLOB mark-vs-limit initial margin valuation and isolated subaccount transfer cushions.
 */
export function computeMaxOrderBase(opts: {
  buyingPowerUsd: number | null;
  priceUsd: number | null;
  markUsd?: number | null;
  leverage: number;
  feeRate: number;
  slippageRate: number;
  isMarket: boolean;
  isolated?: boolean;
}): { costRate: number; maxBase: number | null; maxNotionalUsd: number | null } {
  const lev = Math.max(1, opts.leverage || 1);
  const slipFactor = opts.isMarket ? 1 + Math.max(0, opts.slippageRate) : 1;
  // On CLOB limit orders, Phoenix checks initial margin against max(limitPrice, markPrice) so a deep limit bid
  // below mark still locks mark-based initial margin. Scale costRate accordingly so shortfall & Max never under-fund.
  const limitMarkScale =
    !opts.isMarket && opts.priceUsd && opts.priceUsd > 0 && opts.markUsd && opts.markUsd > opts.priceUsd
      ? opts.markUsd / opts.priceUsd
      : 1;
  const isoFactor = opts.isolated ? 1.012 : 1;
  const costRate = ((limitMarkScale / lev) * isoFactor + Math.max(0, opts.feeRate)) * slipFactor;
  if (opts.buyingPowerUsd == null || !(opts.buyingPowerUsd > 0) || !opts.priceUsd || !(opts.priceUsd > 0) || !(costRate > 0)) {
    return { costRate, maxBase: null, maxNotionalUsd: null };
  }
  const maxNotionalUsd = opts.buyingPowerUsd / (costRate * 1.02);
  const maxBase = maxNotionalUsd / opts.priceUsd;
  return { costRate, maxBase, maxNotionalUsd };
}

/** Minimum executable base lot size for a market (`10 ** -baseLotsDecimals`, supporting negative lot decimals like PUMP=-2 -> 100). */
export function minOrderBaseFor(baseLotsDecimals?: number | null): number {
  const raw = Number.isFinite(baseLotsDecimals) ? Math.floor(baseLotsDecimals as number) : 4;
  const dec = Math.max(-9, Math.min(12, raw));
  if (dec < 0) return 10 ** -dec;
  return Number((10 ** -dec).toFixed(dec));
}

/**
 * Snaps an order or trigger price to the market's tick increment without IEEE-754 float tails.
 */
export function snapOrderPrice(price: number, tick?: number | null, dp?: number | null): number {
  if (!(price > 0) || !Number.isFinite(price)) return 0;
  const fallbackStep = dp != null && Number.isFinite(dp) && dp >= 0 ? 10 ** -Math.min(10, Math.floor(dp)) : 0;
  const step = tick != null && Number.isFinite(tick) && tick > 0 ? tick : fallbackStep;
  if (!(step > 0)) return price;
  const inv = Math.round(1 / step);
  if (inv > 0 && Math.abs(1 / inv - step) < step * 1e-9) {
    return Math.max(step, Math.round(price * inv) / inv);
  }
  return Math.max(step, Number((Math.round(price / step) * step).toFixed(10)));
}

/**
 * When `/api/wallet/holdings` has loaded (`walletPowerUsd > 0`) while `/api/live/account` timed out (`available == null`),
 * treat `effectiveAvailable` as `0` once the initial account read grace window expires so `shortfall` funds from wallet
 * instead of submitting an unfunded order that fails with HTTP 400.
 */
export function effectiveAvailableForShortfall(
  available: number | null,
  walletPowerUsd: number,
  accountReadPending: boolean,
): number | null {
  if (available != null) return available;
  if (!accountReadPending && walletPowerUsd > 0) return 0;
  return null;
}
