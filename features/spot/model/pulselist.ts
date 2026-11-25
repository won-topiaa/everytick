import { passesRisk, type RiskPass } from "../../workspace/tokencols.ts";

export interface PulseToken {
  createdAt: number | null;
  graduatedAt: number | null;
  curve: number | null;
  vol5m: number;
  vol24h: number;
  risk: number;
  stage: "new" | "stretch" | "migrated" | "live";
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
  lists.stretch.sort((a, b) => (b.curve ?? 0) - (a.curve ?? 0) || b.vol5m - a.vol5m);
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

export function readStages<T extends PulseToken>(lists: StageLists<T>, risk: RiskPass) {
  return {
    fresh: riskPage(lists.fresh, risk, 40),
    stretch: riskPage(lists.stretch, risk, 40),
    migrated: riskPage(lists.migrated, risk, 40),
    listed: riskPage(lists.listed, risk, 40),
  };
}
