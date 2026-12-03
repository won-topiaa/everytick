/**
 * Deterministic, 100%-on-chain Anti-Bot Shield & Alpha Edge Engine.
 * Eliminates MC-pumping wash-bots, Dev-hoard bundle traps, serial rugger factories,
 * copycat duplicate clones, and dead -90% rugs using ONLY real node telemetry.
 */
import type { LiquidityEvent, TrenchAsset } from "./trench";

export type ShieldMode = "strict" | "balanced" | "off";

export type BotReason =
  | "devHoard"
  | "mcPump"
  | "serialDev"
  | "clone"
  | "deadRug"
  | "unsafeAuth"
  | "custom";

export interface CustomShieldFilters {
  minMc: number;
  maxMc: number;
  minHolders: number;
  maxDevPct: number;
  maxTop10Pct: number;
  minOrganic: number;
  hideClones: boolean;
  hideDead: boolean;
}

export const DEFAULT_CUSTOM_FILTERS: CustomShieldFilters = {
  minMc: 0,
  maxMc: 0,
  minHolders: 0,
  maxDevPct: 22,
  maxTop10Pct: 55,
  minOrganic: 0,
  hideClones: true,
  hideDead: true,
};

export interface AlphaEdge {
  score: number;
  volAccel: number;
  buyPressurePct: number | null;
  lpAddUsd: number;
  isClean: boolean;
  isBreakout: boolean;
  badges: { label: string; tone: "ok" | "cyan" | "warn" }[];
}

export interface ShieldStats {
  total: number;
  passed: number;
  blocked: number;
  reasons: Record<BotReason, number>;
}

export function classifyBot(
  a: TrenchAsset,
  mode: ShieldMode,
  custom?: Partial<CustomShieldFilters>,
): BotReason | null {
  // Verified tokenized equities & Pre-IPO are never meme spam bots
  if (a.assetClass === "stock" || a.assetClass === "preipo" || a.verified) {
    return null;
  }

  // Apply explicit user numeric range filters even if shield is balanced/strict
  if (custom) {
    if (custom.minMc && custom.minMc > 0 && (a.mcap == null || a.mcap < custom.minMc)) return "custom";
    if (custom.maxMc && custom.maxMc > 0 && a.mcap != null && a.mcap > custom.maxMc) return "custom";
    if (custom.minHolders && custom.minHolders > 0 && (a.holders == null || a.holders < custom.minHolders)) return "custom";
    if (custom.minOrganic && custom.minOrganic > 0 && (a.organic == null || a.organic < custom.minOrganic)) return "custom";
  }

  if (mode === "off") return null;

  const strict = mode === "strict";
  const maxDev = custom?.maxDevPct && custom.maxDevPct > 0 ? custom.maxDevPct : strict ? 12 : 22;
  const maxTop10 = custom?.maxTop10Pct && custom.maxTop10Pct > 0 ? custom.maxTop10Pct : strict ? 42 : 55;

  // 1. Dead / Rugged token (-88%+ crash or zero price with inflated historical vol)
  const hideDead = custom?.hideDead ?? true;
  if (hideDead) {
    if ((a.change1h != null && a.change1h <= -88) || (a.change24h != null && a.change24h <= -92)) {
      return "deadRug";
    }
    if (a.price == null && a.vol24h >= 50_000) {
      return "deadRug";
    }
  }

  // 2. Bundle / Dev-Hoard trap (e.g., D 79%, Top10 85%)
  if (a.devPct != null && a.devPct >= maxDev) return "devHoard";
  if (a.top10Pct != null && a.top10Pct >= maxTop10) return "devHoard";

  // 3. Serial spam deployer factory (e.g., 164/271, 59/97)
  if (a.devMints != null) {
    const migRate = a.devMigrations != null && a.devMints > 0 ? a.devMigrations / a.devMints : 0;
    if (a.devMints >= (strict ? 15 : 40)) return "serialDev";
    if (a.devMints >= (strict ? 8 : 20) && migRate < 0.08) return "serialDev";
  }

  // 4. MC-Pump & Wash-Trading Bot detection (high MC or vol with tiny real holder/trader base)
  const holders = a.holders ?? null;
  if (a.stage !== "new") {
    // High MC with handful of wallets -> textbook MC-pumping bot
    if (a.mcap != null && a.mcap >= (strict ? 15_000 : 25_000) && holders != null && holders <= (strict ? 25 : 15)) {
      return "mcPump";
    }
    // High 1h/24h volume cycled through <= 10 unique wallets -> wash bot
    if ((a.vol1h >= 8_000 || a.vol24h >= 25_000) && a.traders1h > 0 && a.traders1h <= (strict ? 14 : 9)) {
      return "mcPump";
    }
    // Low organic volume score on high-volume / high-MC token
    if (a.organic != null && a.organic > 0 && a.organic < (strict ? 35 : 20) && (a.vol1h >= 5_000 || (a.mcap ?? 0) >= 20_000)) {
      return "mcPump";
    }
    // Absurd volume per holder (> $2,500/holder in 1h) -> single-cluster wash pumping
    if (a.vol1h >= 15_000 && holders != null && holders > 0 && a.vol1h / holders > (strict ? 1500 : 2500)) {
      return "mcPump";
    }
    // Strict mode requires minimal real community on stretch/migrated
    if (strict && holders != null && holders < 12) {
      return "mcPump";
    }
  } else if (a.mcap != null && a.mcap >= 40_000 && holders != null && holders <= 8) {
    // Even brand-new launches with $40K+ MC and <= 8 holders are instant bundle-pumps
    return "mcPump";
  }

  // 5. Unsafe mint/freeze authority on graduated or live pools
  if ((a.stage === "migrated" || a.stage === "live") && (a.mintRenounced === false || a.freezeRenounced === false)) {
    return "unsafeAuth";
  }
  if (strict && a.risk >= 65) {
    return "devHoard";
  }

  return null;
}

function cloneKey(a: TrenchAsset): string {
  const s = a.symbol.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  const n = a.name.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!s || s === "new" || s === "token") return "";
  return s + "|" + n.slice(0, 14);
}

/** Filters a list through the Anti-Bot Shield (including duplicate copycat clone suppression) and returns exact kill stats. */
export function filterWithShield(
  list: TrenchAsset[],
  mode: ShieldMode,
  custom?: Partial<CustomShieldFilters>,
): { clean: TrenchAsset[]; stats: ShieldStats } {
  const reasons: Record<BotReason, number> = {
    devHoard: 0,
    mcPump: 0,
    serialDev: 0,
    clone: 0,
    deadRug: 0,
    unsafeAuth: 0,
    custom: 0,
  };

  const pass1: TrenchAsset[] = [];
  for (const a of list) {
    const r = classifyBot(a, mode, custom);
    if (r) {
      reasons[r] += 1;
    } else {
      pass1.push(a);
    }
  }

  const hideClones = mode !== "off" && (custom?.hideClones ?? true);
  if (!hideClones) {
    return {
      clean: pass1,
      stats: { total: list.length, passed: pass1.length, blocked: list.length - pass1.length, reasons },
    };
  }

  // Keep only the strongest authentic token per normalized (symbol + name) clone group
  const bestByClone = new Map<string, TrenchAsset>();
  const scoreForClone = (a: TrenchAsset) =>
    (a.verified ? 1e9 : 0) + (a.holders || 0) * 100 + (a.organic || 0) * 10 + (a.vol1h || 0) * 0.01;

  for (const a of pass1) {
    if (a.assetClass !== "meme") continue;
    const k = cloneKey(a);
    if (!k) continue;
    const prev = bestByClone.get(k);
    if (!prev || scoreForClone(a) > scoreForClone(prev)) {
      bestByClone.set(k, a);
    }
  }

  const clean: TrenchAsset[] = [];
  const emittedClone = new Set<string>();
  for (const a of pass1) {
    if (a.assetClass === "meme") {
      const k = cloneKey(a);
      if (k) {
        const winner = bestByClone.get(k);
        if (winner && winner.mint !== a.mint) {
          reasons.clone += 1;
          continue;
        }
        if (emittedClone.has(k)) {
          reasons.clone += 1;
          continue;
        }
        emittedClone.add(k);
      }
    }
    clean.push(a);
  }

  return {
    clean,
    stats: { total: list.length, passed: clean.length, blocked: list.length - clean.length, reasons },
  };
}

/** Aggregates real-time LP add USD per mint from live /api/tokens/liquidity events. */
export function buildLpAddMap(events: LiquidityEvent[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const ev of events) {
    if (!ev?.mint) continue;
    if (ev.kind === "add" || ev.kind === "new") {
      m.set(ev.mint, (m.get(ev.mint) || 0) + Math.max(0, Number(ev.usd || 0)));
    }
  }
  return m;
}

/** Computes transparent, 100%-real Alpha Edge intelligence for any Trench asset (no synthetic noise). */
export function computeAlphaEdge(a: TrenchAsset, lpAddMap?: Map<string, number>): AlphaEdge {
  const volAccel = a.vol5m > 500 && a.vol1h > 0 ? (a.vol5m * 12) / a.vol1h : 0;
  const b = a.buyUsd1h ?? 0;
  const s = a.sellUsd1h ?? 0;
  const buyPressurePct =
    b + s > 0
      ? (b / (b + s)) * 100
      : a.buys1h + a.sells1h > 0
        ? (a.buys1h / (a.buys1h + a.sells1h)) * 100
        : null;
  const lpAddUsd = lpAddMap?.get(a.mint) || 0;

  const isClean =
    (a.devPct == null || a.devPct <= 3) &&
    (a.top10Pct == null || a.top10Pct <= 25) &&
    a.mintRenounced !== false &&
    (a.organic == null || a.organic >= 65);

  const isBreakout =
    volAccel >= 2.0 &&
    (buyPressurePct == null || buyPressurePct >= 56) &&
    (a.holders == null || a.holders >= 20);

  let score = 50;
  if (a.organic != null) score += (a.organic - 50) * 0.35;
  if (buyPressurePct != null) score += (buyPressurePct - 50) * 0.4;
  if (volAccel >= 1.5) score += Math.min(18, (volAccel - 1) * 6);
  if (lpAddUsd >= 1000) score += Math.min(12, Math.log10(lpAddUsd) * 3);
  if (a.devPct != null) score -= a.devPct * 0.8;
  if (a.top10Pct != null && a.top10Pct > 25) score -= (a.top10Pct - 25) * 0.5;
  if (a.mintRenounced === true) score += 5;
  score = Math.max(0, Math.min(99, Math.round(score)));

  const badges: AlphaEdge["badges"] = [];
  if (volAccel >= 2.0) badges.push({ label: `ACCEL ${volAccel.toFixed(1)}x`, tone: "warn" });
  if (lpAddUsd >= 1000) {
    const k = lpAddUsd >= 1e3 ? `$${(lpAddUsd / 1e3).toFixed(1)}K` : `$${lpAddUsd.toFixed(0)}`;
    badges.push({ label: `LP +${k}`, tone: "cyan" });
  }
  if (a.netBuyers5m && a.netBuyers5m >= 6) {
    badges.push({ label: `+${a.netBuyers5m} buyers`, tone: "ok" });
  }
  if (isClean && a.stage !== "new") {
    badges.push({ label: "CLEAN", tone: "ok" });
  }

  return { score, volAccel, buyPressurePct, lpAddUsd, isClean, isBreakout, badges };
}
