/**
 * Pure deterministic Consumer Spend-to-Own model:
 * Connects everyday spending patterns & daily habits to tokenized traditional assets on Solana
 * (SPYx, NVDAx, AAPLx, TSLAx, GOOGLx, JITOSOL) with compounding projections and streak tracking.
 */

export interface SpendHabitPreset {
  id: string;
  label: string;
  everyday: string;
  usdPerTrigger: number;
  cadencePerWeek: number;
  symbol: string;
  spotSymbol: string;
  why: string;
}

export const SPEND_HABITS: readonly SpendHabitPreset[] = [
  {
    id: "coffee-spy",
    label: "Daily Coffee → S&P 500",
    everyday: "$6 coffee",
    usdPerTrigger: 6,
    cadencePerWeek: 5,
    symbol: "SPY",
    spotSymbol: "SPYx",
    why: "Match every weekday coffee with fractional 24/7 S&P 500 ownership on Solana.",
  },
  {
    id: "ai-nvda",
    label: "AI Subscriptions → NVIDIA",
    everyday: "$20 AI tools",
    usdPerTrigger: 20,
    cadencePerWeek: 1,
    symbol: "NVDA",
    spotSymbol: "NVDAx",
    why: "Every time you pay for AI tools, own the compute powering them via NVDAx.",
  },
  {
    id: "tech-aapl",
    label: "App Store & Devices → Apple",
    everyday: "$15 tech spend",
    usdPerTrigger: 15,
    cadencePerWeek: 1,
    symbol: "AAPL",
    spotSymbol: "AAPLx",
    why: "Turn recurring device & app spending into fractional AAPLx shares.",
  },
  {
    id: "ride-tsla",
    label: "Rides & Commute → Tesla",
    everyday: "$25 commute",
    usdPerTrigger: 25,
    cadencePerWeek: 1,
    symbol: "TSLA",
    spotSymbol: "TSLAx",
    why: "Offset weekly transport costs by steadily accumulating TSLAx.",
  },
  {
    id: "roundup-jitosol",
    label: "Swap Round-Up → Staked SOL",
    everyday: "$10 round-up",
    usdPerTrigger: 10,
    cadencePerWeek: 3,
    symbol: "JITOSOL",
    spotSymbol: "JitoSOL",
    why: "Sweep small swap change into staking-yield JitoSOL usable as 0.xyz collateral.",
  },
];

export interface JourneyProjection {
  years: number;
  contributedUsd: number;
  projectedUsd: number;
  gainUsd: number;
}

/** Monthly compounding projection for daily habit investing (optional 0.xyz collateral yield boost). */
export function projectHabitJourney(
  dailyUsd: number,
  baseAnnualReturnPct = 9,
  yieldBoostPct = 0,
  yearsList: readonly number[] = [1, 3, 5],
): JourneyProjection[] {
  const safeDaily = Math.max(0, Number.isFinite(dailyUsd) ? dailyUsd : 0);
  const monthlyContrib = (safeDaily * 365) / 12;
  const r = Math.max(0, (baseAnnualReturnPct + yieldBoostPct) / 100) / 12;

  return yearsList.map((years) => {
    const months = Math.max(1, Math.round(years * 12));
    const contributedUsd = Math.round(monthlyContrib * months);
    const projectedUsd =
      r > 0
        ? Math.round(monthlyContrib * ((Math.pow(1 + r, months) - 1) / r))
        : contributedUsd;
    return {
      years,
      contributedUsd,
      projectedUsd,
      gainUsd: Math.max(0, projectedUsd - contributedUsd),
    };
  });
}

export interface HabitCheckIn {
  at: number;
  habitId: string;
  symbol: string;
  usd: number;
  sig?: string;
}

/** Computes consecutive UTC day streak and total invested USD from completed check-ins. */
export function summarizeHabitStreak(checkIns: HabitCheckIn[], nowMs = Date.now()): {
  streakDays: number;
  totalInvestedUsd: number;
  count: number;
  tier: string;
} {
  if (!checkIns.length) {
    return { streakDays: 0, totalInvestedUsd: 0, count: 0, tier: "Starter" };
  }
  const dayKey = (ms: number) => Math.floor(ms / 86_400_000);
  const days = new Set(checkIns.map((c) => dayKey(c.at)));
  const today = dayKey(nowMs);
  let cursor = days.has(today) ? today : days.has(today - 1) ? today - 1 : -1;
  let streakDays = 0;
  while (cursor >= 0 && days.has(cursor)) {
    streakDays += 1;
    cursor -= 1;
  }
  const totalInvestedUsd = checkIns.reduce((s, c) => s + Math.max(0, c.usd || 0), 0);
  const tier =
    streakDays >= 30 ? "Compounder" : streakDays >= 7 ? "7-Day Stacker" : checkIns.length >= 1 ? "First Brick" : "Starter";
  return { streakDays, totalInvestedUsd, count: checkIns.length, tier };
}
