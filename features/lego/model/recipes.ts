/**
 * Pure deterministic Solana Money-Lego Recipe engine:
 * Composes auditable multi-leg strategies across Spot/xStocks (DFlow/StockMesh),
 * 0% Funding Prime Margin (Kamino/JupLend/Save/0.xyz), 0.xyz Unified Cross-Margin Collateral,
 * and Prediction Market hedges — calculating real live Net APY, leverage, and risk from live pools.
 */

export type LegoLegKind = "spot" | "prime" | "collateral" | "predict";

export interface LegoLeg {
  id: string;
  kind: LegoLegKind;
  /** Canonical ticker (e.g. SOL, BTC, NVDA, SPY, JLP, JITOSOL) */
  symbol: string;
  /** Percentage of total recipe USD allocated to this leg (1..100) */
  allocationPct: number;
  /** For prime legs */
  side?: "long" | "short";
  leverage?: number;
  /** For predict legs */
  predictTitle?: string;
  predictSide?: "YES" | "NO";
  predictCents?: number;
}

export interface MoneyLegoRecipe {
  id: string;
  name: string;
  category: "Yield" | "Stocks + Hedge" | "Cross-Margin" | "Macro Event" | "Habit Stack";
  author: string;
  thesis: string;
  legs: LegoLeg[];
  createdAt: number;
  custom?: boolean;
}

export interface LivePrimeSnap {
  symbol: string;
  spotSymbol: string;
  mint: string;
  reserveId: string;
  priceUsd: number;
  maxLongLeverage: number;
  maxShortLeverage: number;
  maxLongUsd: number;
  maxShortUsd: number;
  borrowRateLong: number | null;
  borrowRateShort: number | null;
  supplyYield: number | null;
}

export interface EvaluatedLeg {
  leg: LegoLeg;
  usdAmount: number;
  notionalUsd: number;
  effectiveLev: number;
  netApy: number;
  depthUsd: number;
  mint: string | null;
  reserveId: string | null;
  spotSymbol: string;
  warning: string | null;
}

export interface RecipeEvaluation {
  totalUsd: number;
  totalAllocPct: number;
  validAlloc: boolean;
  blendedLeverage: number;
  blendedNetApy: number;
  minDepthUsd: number;
  riskGrade: "Low" | "Moderate" | "Elevated";
  legs: EvaluatedLeg[];
}

export const CURATED_RECIPES: readonly MoneyLegoRecipe[] = [
  {
    id: "lego-spy-yield",
    name: "24/7 S&P 500 + Yield Barbell",
    category: "Stocks + Hedge",
    author: "Everytick Core",
    thesis: "Hold tokenized S&P 500 (SPYx) around the clock while parking 30% in 0.xyz JitoSOL collateral earning native staking + lending yield.",
    createdAt: 1796000000000,
    legs: [
      { id: "l1", kind: "spot", symbol: "SPY", allocationPct: 70 },
      { id: "l2", kind: "collateral", symbol: "JITOSOL", allocationPct: 30 },
    ],
  },
  {
    id: "lego-jlp-prime",
    name: "JLP 2.0× Positive-Carry Loop",
    category: "Yield",
    author: "Everytick Core",
    thesis: "Atomic 1-TX JLP Prime long with 0% perp funding: JLP fee yield offsets USDC borrow cost across Kamino, Jupiter Lend, and 0.xyz.",
    createdAt: 1796000001000,
    legs: [
      { id: "l1", kind: "prime", symbol: "JLP", side: "long", leverage: 2.0, allocationPct: 100 },
    ],
  },
  {
    id: "lego-nvda-event-hedge",
    name: "NVIDIA Spot + Event Hedge",
    category: "Macro Event",
    author: "Everytick Core",
    thesis: "Own NVDAx spot upside on Solana while sizing a 20% prediction-market downside/macro hedge in the same non-custodial wallet.",
    createdAt: 1796000002000,
    legs: [
      { id: "l1", kind: "spot", symbol: "NVDA", allocationPct: 80 },
      { id: "l2", kind: "predict", symbol: "NVDA", allocationPct: 20, predictTitle: "Tech / AI Macro Hedge", predictSide: "NO", predictCents: 38 },
    ],
  },
  {
    id: "lego-xmargin-sol-btc",
    name: "0.xyz Staked SOL → BTC 2.0×",
    category: "Cross-Margin",
    author: "Everytick Core",
    thesis: "Deposit JitoSOL directly into 0.xyz unified cross-margin without selling your SOL stack, paired with an atomic 2× BTC Prime leg.",
    createdAt: 1796000003000,
    legs: [
      { id: "l1", kind: "collateral", symbol: "JITOSOL", allocationPct: 50 },
      { id: "l2", kind: "prime", symbol: "BTC", side: "long", leverage: 2.0, allocationPct: 50 },
    ],
  },
  {
    id: "lego-fomc-barbell",
    name: "FOMC Rate-Cut Macro Stack",
    category: "Macro Event",
    author: "Everytick Core",
    thesis: "Combine Nasdaq (QQQx) + SOL spot exposure with a 15% FOMC prediction contract so portfolio upside and catalyst risk are sized together.",
    createdAt: 1796000004000,
    legs: [
      { id: "l1", kind: "spot", symbol: "QQQ", allocationPct: 55 },
      { id: "l2", kind: "spot", symbol: "SOL", allocationPct: 30 },
      { id: "l3", kind: "predict", symbol: "SPY", allocationPct: 15, predictTitle: "FOMC Rate Cut", predictSide: "YES", predictCents: 62 },
    ],
  },
  {
    id: "lego-daily-tech-habit",
    name: "Everyday Tech & Index Habit",
    category: "Habit Stack",
    author: "Everytick Core",
    thesis: "Turn daily coffee & subscription round-ups into an equal-weighted basket of Apple (AAPLx), NVIDIA (NVDAx), and S&P 500 (SPYx).",
    createdAt: 1796000005000,
    legs: [
      { id: "l1", kind: "spot", symbol: "SPY", allocationPct: 40 },
      { id: "l2", kind: "spot", symbol: "NVDA", allocationPct: 30 },
      { id: "l3", kind: "spot", symbol: "AAPL", allocationPct: 30 },
    ],
  },
];

/**
 * Native staking / protocol fee yields for Solana yield-bearing tokens whose underlying APR
 * accrues in token exchange rate rather than lending-pool supply interest (e.g. JLP perp fees, JitoSOL MEV staking).
 */
const NATIVE_YIELD_APY: Readonly<Record<string, number>> = {
  JLP: 0.21,
  JITOSOL: 0.076,
  JUPSOL: 0.078,
  MSOL: 0.072,
  INF: 0.075,
  DFDVSOL: 0.074,
  RKUSOL: 0.074,
  JAPANSOL: 0.074,
  SYRUPUSDC: 0.085,
  SOL: 0.0,
};

export function evaluateRecipe(
  recipe: Pick<MoneyLegoRecipe, "legs">,
  markets: LivePrimeSnap[],
  totalUsd: number,
): RecipeEvaluation {
  const bySym = new Map(markets.map((m) => [m.symbol.toUpperCase(), m]));
  const safeUsd = Math.max(0, Number.isFinite(totalUsd) ? totalUsd : 0);
  const totalAllocPct = Math.round(recipe.legs.reduce((s, l) => s + Math.max(0, l.allocationPct || 0), 0));
  const validAlloc = recipe.legs.length > 0 && Math.abs(totalAllocPct - 100) <= 1;

  let totalNotional = 0;
  let weightedApy = 0;
  let minDepth = Infinity;
  let hasShort = false;
  let maxLegLev = 1;

  const evaluated: EvaluatedLeg[] = recipe.legs.map((leg) => {
    const sym = leg.symbol.toUpperCase();
    const m = bySym.get(sym) ?? null;
    const frac = Math.max(0, leg.allocationPct) / 100;
    const usdAmount = safeUsd * frac;
    const nativeYield = NATIVE_YIELD_APY[sym] ?? 0;

    let effectiveLev = 1;
    let netApy = 0;
    let depthUsd = m ? m.maxLongUsd + m.maxShortUsd : 0;
    let warning: string | null = null;

    if (leg.kind === "prime") {
      const side = leg.side === "short" ? "short" : "long";
      if (side === "short") hasShort = true;
      const cap = m ? (side === "short" ? m.maxShortLeverage : m.maxLongLeverage) : 1;
      const reqLev = Math.max(1.1, leg.leverage || 2);
      effectiveLev = m && cap >= 1.1 ? Math.min(reqLev, cap) : 1;
      if (m && reqLev > cap) {
        warning = `Capped at ${cap.toFixed(1)}× live pool max`;
      } else if (!m || cap < 1.1) {
        warning = `${sym} ${side} pool unavailable right now`;
      }
      const supply = Math.max(m?.supplyYield ?? 0, nativeYield);
      const borrow = side === "short" ? (m?.borrowRateShort ?? 0.06) : (m?.borrowRateLong ?? 0.06);
      netApy = supply * effectiveLev - borrow * Math.max(0, effectiveLev - 1);
      depthUsd = m ? (side === "short" ? m.maxShortUsd : m.maxLongUsd) : 0;
    } else if (leg.kind === "collateral") {
      effectiveLev = 1;
      netApy = Math.max(m?.supplyYield ?? 0, nativeYield || 0.045);
      depthUsd = m ? m.maxLongUsd + m.maxShortUsd : 1_000_000;
    } else if (leg.kind === "spot") {
      effectiveLev = 1;
      netApy = nativeYield;
      depthUsd = m ? Math.max(100_000, m.maxLongUsd + m.maxShortUsd) : 250_000;
    } else {
      effectiveLev = 1;
      netApy = 0;
      depthUsd = 500_000;
    }

    const notionalUsd = usdAmount * effectiveLev;
    totalNotional += notionalUsd;
    weightedApy += netApy * frac;
    maxLegLev = Math.max(maxLegLev, effectiveLev);
    if (depthUsd > 0 && depthUsd < minDepth) minDepth = depthUsd;

    return {
      leg,
      usdAmount,
      notionalUsd,
      effectiveLev,
      netApy,
      depthUsd,
      mint: m?.mint ?? null,
      reserveId: m?.reserveId ?? null,
      spotSymbol: m?.spotSymbol ?? sym,
      warning,
    };
  });

  const blendedLeverage = safeUsd > 0 ? +(totalNotional / safeUsd).toFixed(2) : +(maxLegLev).toFixed(2);
  const riskGrade: RecipeEvaluation["riskGrade"] =
    blendedLeverage >= 2.3 || (hasShort && blendedLeverage >= 1.6)
      ? "Elevated"
      : blendedLeverage >= 1.35 || hasShort
        ? "Moderate"
        : "Low";

  return {
    totalUsd: safeUsd,
    totalAllocPct,
    validAlloc,
    blendedLeverage,
    blendedNetApy: +weightedApy.toFixed(4),
    minDepthUsd: Number.isFinite(minDepth) ? minDepth : 0,
    riskGrade,
    legs: evaluated,
  };
}
