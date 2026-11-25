/**
 * The lists a Tokens block can show. The Spot page had two screens for this (a table of what trades most, a board
 * of launches by stage); a block has one list and a row of names above it, so each list is a column here.
 * `source` says where the rows come from, `change` which move the row shows (a launch is judged over minutes,
 * a traded token over a day), `age` which moment the row counts from, `volume` whether the day's volume is said.
 */
export interface TokenCol { key: string; label: string; source: "trending" | "pulse"; change: "change5m" | "change24h"; age: "createdAt" | "graduatedAt" | null; volume: boolean }

export const TOKEN_COLS: readonly TokenCol[] = [
  { key: "traded", label: "Top traded", source: "trending", change: "change24h", age: null, volume: true },
  { key: "trending", label: "Trending", source: "trending", change: "change24h", age: null, volume: true },
  { key: "verified", label: "Verified", source: "trending", change: "change24h", age: null, volume: true },
  { key: "fresh", label: "New", source: "pulse", change: "change5m", age: "createdAt", volume: false },
  { key: "stretch", label: "Final stretch", source: "pulse", change: "change5m", age: "createdAt", volume: false },
  { key: "migrated", label: "Migrated", source: "pulse", change: "change5m", age: "graduatedAt", volume: false },
];

/** The column a block shows: the one it kept, or New for a block from before there was a choice (and for anything unknown). */
export function tokenCol(key: unknown): TokenCol {
  return TOKEN_COLS.find((c) => c.key === key) || TOKEN_COLS.find((c) => c.key === "fresh")!;
}

/** The risk filter of a list: everything, only what scores clean, or everything short of high risk. */
export type RiskPass = "all" | "clean" | "caution";
export const RISK_PASS: readonly { value: RiskPass; label: string }[] = [
  { value: "all", label: "Any risk" }, { value: "clean", label: "Clean only" }, { value: "caution", label: "No high risk" },
];
export function riskPass(v: unknown): RiskPass { return v === "clean" || v === "caution" ? v : "all"; }
export function passesRisk(risk: number | null | undefined, pass: RiskPass): boolean {
  if (pass === "all") return true;
  if (risk == null || !Number.isFinite(risk)) return false;   // not scored yet: not known to be clean
  return pass === "clean" ? risk < 30 : risk < 60;
}
