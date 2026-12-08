/**
 * Pure, deterministic Auto Take-Profit / Stop-Loss & Trailing-Stop engine
 * for Solana Memecoins, Tokenized Stocks & Pre-IPO positions.
 */

export type TpSlPresetId = "off" | "scalp" | "moonbag" | "degen" | "stock" | "custom";

export interface TpLevel {
  pct: number;      // e.g., 100 = +100% (2x)
  sellPct: number;  // % of position to sell when hit (1..100)
  fired?: boolean;
  sig?: string;
}

export interface TpSlConfig {
  preset: TpSlPresetId;
  tpLevels: TpLevel[];
  slPct: number;        // positive number e.g., 25 means -25% stop loss (0 = disabled)
  trailingPct: number;  // positive number e.g., 15 means -15% from peakPrice (0 = disabled)
}

export interface ArmedTpSlRule {
  id: string;
  owner: string;
  mint: string;
  symbol: string;
  icon: string | null;
  decimals: number;
  assetClass?: "meme" | "stock" | "preipo";
  payoutUnit: "SOL" | "USD";
  entryPrice: number;
  entryAmount: number;
  remainingAmount: number;
  peakPrice: number;
  createdAt: number;
  preset: TpSlPresetId;
  tpLevels: TpLevel[];
  slPct: number;
  trailingPct: number;
  status: "armed" | "executing" | "filled" | "cancelled" | "paused";
  failCount?: number;
  lastSig?: string;
  lastTriggerNote?: string;
}

export const TPSL_PRESETS: Record<Exclude<TpSlPresetId, "off" | "custom">, { label: string; blurb: string; config: TpSlConfig }> = {
  scalp: {
    label: "Scalp",
    blurb: "TP +50% (100%) · SL -20%",
    config: {
      preset: "scalp",
      tpLevels: [{ pct: 50, sellPct: 100 }],
      slPct: 20,
      trailingPct: 0,
    },
  },
  moonbag: {
    label: "2x Moonbag",
    blurb: "TP1 +100% (50%) · TP2 +300% (50%) · SL -30% · Trail 20%",
    config: {
      preset: "moonbag",
      tpLevels: [
        { pct: 100, sellPct: 50 },
        { pct: 300, sellPct: 50 },
      ],
      slPct: 30,
      trailingPct: 20,
    },
  },
  degen: {
    label: "Degen 3x",
    blurb: "TP1 +100% (40%) · TP2 +250% (40%) · SL -35%",
    config: {
      preset: "degen",
      tpLevels: [
        { pct: 100, sellPct: 40 },
        { pct: 250, sellPct: 40 },
      ],
      slPct: 35,
      trailingPct: 0,
    },
  },
  stock: {
    label: "Stock Swing",
    blurb: "TP +15% (100%) · SL -8% · Trail 6%",
    config: {
      preset: "stock",
      tpLevels: [{ pct: 15, sellPct: 100 }],
      slPct: 8,
      trailingPct: 6,
    },
  },
};

export const OFF_TPSL_CONFIG: TpSlConfig = {
  preset: "off",
  tpLevels: [],
  slPct: 0,
  trailingPct: 0,
};

export function configForPreset(id: TpSlPresetId, current?: TpSlConfig): TpSlConfig {
  if (id === "off") return OFF_TPSL_CONFIG;
  if (id === "custom") {
    return current && current.preset !== "off"
      ? { ...current, preset: "custom", tpLevels: current.tpLevels.map((l) => ({ ...l, fired: false })) }
      : { preset: "custom", tpLevels: [{ pct: 80, sellPct: 50 }, { pct: 200, sellPct: 50 }], slPct: 25, trailingPct: 0 };
  }
  const p = TPSL_PRESETS[id].config;
  return { ...p, tpLevels: p.tpLevels.map((l) => ({ ...l, fired: false })) };
}

let ruleSeq = 0;

export function autoExitSlippageBps(assetClass?: "meme" | "stock" | "preipo"): number {
  return assetClass === "stock" || assetClass === "preipo" ? 150 : 450;
}

export function createArmedRule(opts: {
  owner: string;
  mint: string;
  symbol: string;
  icon: string | null;
  decimals: number;
  assetClass?: "meme" | "stock" | "preipo";
  payoutUnit: "SOL" | "USD";
  entryPrice: number;
  entryAmount: number;
  config: TpSlConfig;
  now?: number;
}): ArmedTpSlRule | null {
  if (opts.config.preset === "off") return null;
  if (!(opts.entryPrice > 0) || !(opts.entryAmount > 0)) return null;
  const hasTp = opts.config.tpLevels.some((l) => l.pct > 0 && l.sellPct > 0);
  const hasSl = opts.config.slPct > 0 || opts.config.trailingPct > 0;
  if (!hasTp && !hasSl) return null;
  const now = opts.now ?? Date.now();
  return {
    id: `tpsl-${opts.mint.slice(0, 6)}-${now.toString(36)}-${(++ruleSeq).toString(36)}`,
    owner: opts.owner,
    mint: opts.mint,
    symbol: opts.symbol,
    icon: opts.icon,
    decimals: opts.decimals,
    assetClass: opts.assetClass,
    payoutUnit: opts.payoutUnit,
    entryPrice: opts.entryPrice,
    entryAmount: opts.entryAmount,
    remainingAmount: opts.entryAmount,
    peakPrice: opts.entryPrice,
    createdAt: now,
    preset: opts.config.preset,
    tpLevels: opts.config.tpLevels.filter((l) => l.pct > 0 && l.sellPct > 0).map((l) => ({ pct: l.pct, sellPct: Math.min(100, l.sellPct), fired: false })),
    slPct: Math.max(0, Math.min(95, opts.config.slPct)),
    trailingPct: Math.max(0, Math.min(90, opts.config.trailingPct)),
    status: "armed",
    failCount: 0,
  };
}

export interface EvalResult {
  nextPeakPrice: number;
  trigger: null | {
    kind: "tp" | "sl" | "trailing";
    tpIndex?: number;
    sellAmount: number;
    reason: string;
  };
}

/** Pure evaluator: updates peakPrice and checks if livePrice breached SL, Trailing SL, or any unfired TP leg. */
export function evaluateArmedRule(rule: ArmedTpSlRule, livePrice: number): EvalResult {
  if (rule.status !== "armed" || !(livePrice > 0) || !(rule.remainingAmount > 0)) {
    return { nextPeakPrice: rule.peakPrice, trigger: null };
  }
  const nextPeakPrice = Math.max(rule.peakPrice, livePrice);

  // 1. Check hard Stop-Loss first (capital protection priority)
  if (rule.slPct > 0) {
    const slPrice = rule.entryPrice * (1 - rule.slPct / 100);
    if (livePrice <= slPrice) {
      return {
        nextPeakPrice,
        trigger: {
          kind: "sl",
          sellAmount: rule.remainingAmount,
          reason: `Stop-Loss -${rule.slPct}% hit`,
        },
      };
    }
  }

  // 2. Check Trailing Stop-Loss (arms once peak has risen above entry, or from peak)
  if (rule.trailingPct > 0 && nextPeakPrice > rule.entryPrice * 1.02) {
    const trailPrice = nextPeakPrice * (1 - rule.trailingPct / 100);
    if (livePrice <= trailPrice) {
      return {
        nextPeakPrice,
        trigger: {
          kind: "trailing",
          sellAmount: rule.remainingAmount,
          reason: `Trailing Stop -${rule.trailingPct}% from peak hit`,
        },
      };
    }
  }

  // 3. Check unfired Take-Profit levels in ascending target order
  for (let i = 0; i < rule.tpLevels.length; i++) {
    const lv = rule.tpLevels[i];
    if (lv.fired) continue;
    const tpPrice = rule.entryPrice * (1 + lv.pct / 100);
    if (livePrice >= tpPrice) {
      const sellAmount = Math.min(rule.remainingAmount, (rule.entryAmount * lv.sellPct) / 100);
      if (sellAmount > 0) {
        return {
          nextPeakPrice,
          trigger: {
            kind: "tp",
            tpIndex: i,
            sellAmount,
            reason: `Take-Profit +${lv.pct}% (${lv.sellPct}% sell) hit`,
          },
        };
      }
    }
  }

  return { nextPeakPrice, trigger: null };
}

export function rulePnlPct(rule: ArmedTpSlRule, livePrice: number | null): number | null {
  if (!(livePrice && livePrice > 0) || !(rule.entryPrice > 0)) return null;
  return ((livePrice - rule.entryPrice) / rule.entryPrice) * 100;
}
