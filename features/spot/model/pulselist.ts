import { passesRisk, type RiskPass } from "../../workspace/tokencols.ts";

export interface PulseToken {
  createdAt: number | null;
  graduatedAt: number | null;
  curve: number | null;
  mcap?: number | null;
  vol5m: number;
  vol24h: number;
  risk: number;
  stage: "new" | "stretch" | "migrated" | "live";
}

/**
 * Comparable graduation-proximity score for Final stretch sorting across all launchpads.
 * Launchpads without an on-chain curve reader (e.g. Meteora DBC, bags.fun, Moonshot, Jupiter Studio)
 * enter stretch via mcap > $30k; mapping their mcap onto 0.55..0.95 prevents pump.fun curves from
 * taking 100% of the Final stretch column while keeping real high-curve tokens near the top.
 */
export function stretchScore(t: PulseToken): number {
  if (t.curve != null && Number.isFinite(t.curve)) return Math.min(0.999, Math.max(0, t.curve));
  if (t.mcap != null && Number.isFinite(t.mcap) && t.mcap > 0) {
    return 0.55 + 0.40 * Math.min(1, Math.max(0, (t.mcap - 30_000) / 60_000));
  }
  return 0;
}

export function stageLists<T extends PulseToken>() {
  return { fresh: [] as T[], stretch: [] as T[], migrated: [] as T[], listed: [] as T[] };
}

export type StageLists<T extends PulseToken> = ReturnType<typeof stageLists<T>>;

export function addToStages<T extends PulseToken>(lists: StageLists<T>, token: T, includeCatalog: boolean) {
  if (includeCatalog) lists.listed.push(token);
  if (token.stage !== "live") lists[token.stage === "new" ? "fresh" : token.stage].push(token);
}

// Each snapshot owns its arrays. Sort them once, then each risk tier reads the first 40 eligible mints.
export function sortStages<T extends PulseToken>(lists: StageLists<T>) {
  lists.fresh.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  lists.stretch.sort((a, b) => stretchScore(b) - stretchScore(a) || b.vol5m - a.vol5m);
  lists.migrated.sort((a, b) => (b.graduatedAt ?? 0) - (a.graduatedAt ?? 0));
  lists.listed.sort((a, b) => b.vol24h - a.vol24h || (b.createdAt ?? 0) - (a.createdAt ?? 0));
  return lists;
}

export function riskPage<T extends { risk: number }>(rows: T[], risk: RiskPass, limit: number): T[] {
  const result: T[] = [];
  for (const token of rows) {
    if (!passesRisk(token.risk, risk)) continue;
    result.push(token);
    if (result.length === limit) break;
  }
  return result;
}

export function readStages<T extends PulseToken>(lists: StageLists<T>, risk: RiskPass, limit = 40) {
  const n = Math.max(1, Math.min(120, Math.round(limit) || 40));
  return {
    fresh: riskPage(lists.fresh, risk, n),
    stretch: riskPage(lists.stretch, risk, n),
    migrated: riskPage(lists.migrated, risk, n),
    listed: riskPage(lists.listed, risk, n),
  };
}
