import { passesRisk, type RiskPass } from "../../workspace/tokencols.ts";
import { inPad } from "./tokenpads.ts";
import type { Token } from "../server/tokens.ts";

export type ExplorerTab = "all" | "trending" | "traded" | "fresh" | "stretch" | "migrated" | "verified";
export const EXPLORER_TABS: readonly { key: ExplorerTab; label: string; hint: string }[] = [
  { key: "all", label: "All", hint: "Unified Solana & memecoin discovery" },
  { key: "trending", label: "Trending", hint: "Most momentum right now" },
  { key: "traded", label: "Top Vol", hint: "Highest 24h trading volume" },
  { key: "fresh", label: "New", hint: "Fresh bonding-curve launches" },
  { key: "stretch", label: "Final Stretch", hint: "Approaching graduation" },
  { key: "migrated", label: "Migrated", hint: "Recently graduated to DEX" },
  { key: "verified", label: "Verified", hint: "Established Solana tokens" },
];

export type SortKey = "default" | "mcap" | "vol24h" | "liquidity" | "change5m" | "change1h" | "change24h" | "age" | "holders" | "risk";
export type SortDir = "desc" | "asc";

export interface PulseFeed {
  filter?: string | null;
  listed?: Token[];
  fresh?: Token[];
  stretch?: Token[];
  migrated?: Token[];
  error?: string | null;
  counts?: { launched1h: number; graduated1h: number; clean: number; byLaunchpad: Record<string, number> };
}

export interface TrendingFeed {
  trending?: Token[];
  traded?: Token[];
  verified?: Token[];
}

function mergeTwo(a: Token, b: Token): Token {
  return {
    ...a,
    price: a.price ?? b.price,
    mcap: a.mcap ?? b.mcap,
    liquidity: a.liquidity ?? b.liquidity,
    holders: a.holders ?? b.holders,
    vol24h: a.vol24h || b.vol24h,
    vol1h: a.vol1h || b.vol1h,
    vol5m: a.vol5m || b.vol5m,
    change5m: a.change5m ?? b.change5m,
    change1h: a.change1h ?? b.change1h,
    change24h: a.change24h ?? b.change24h,
    buyUsd1h: a.buyUsd1h ?? b.buyUsd1h,
    sellUsd1h: a.sellUsd1h ?? b.sellUsd1h,
    createdAt: a.createdAt ?? b.createdAt,
    graduatedAt: a.graduatedAt ?? b.graduatedAt,
    curve: a.curve ?? b.curve,
    launchpad: a.launchpad ?? b.launchpad,
    dev_pct: a.dev_pct ?? b.dev_pct,
    top10_pct: a.top10_pct ?? b.top10_pct,
    verified: a.verified || b.verified,
  };
}

/** Combine pulse and trending feeds into a single deduplicated row list for the selected tab. */
export function mergeExplorerRows(tab: ExplorerTab, pulse: PulseFeed | null, trending: TrendingFeed | null): Token[] {
  if (tab === "trending") return trending?.trending ?? [];
  if (tab === "traded") return trending?.traded ?? [];
  if (tab === "verified") return trending?.verified ?? [];
  if (tab === "fresh") return pulse?.fresh ?? [];
  if (tab === "stretch") return pulse?.stretch ?? [];
  if (tab === "migrated") return pulse?.migrated ?? [];

  // "all": weave trending + top traded + migrated + final stretch + new launches cleanly without duplicates
  const order = [
    ...(trending?.trending ?? []),
    ...(trending?.traded ?? []),
    ...(pulse?.migrated ?? []),
    ...(pulse?.stretch ?? []),
    ...(pulse?.fresh ?? []),
    ...(trending?.verified ?? []),
  ];
  const byMint = new Map<string, Token>();
  for (const t of order) {
    if (!t?.mint) continue;
    const prev = byMint.get(t.mint);
    byMint.set(t.mint, prev ? mergeTwo(prev, t) : t);
  }
  return Array.from(byMint.values());
}

function sortMetric(t: Token, key: SortKey): number {
  switch (key) {
    case "mcap": return t.mcap ?? -1;
    case "vol24h": return t.vol24h ?? -1;
    case "liquidity": return t.liquidity ?? -1;
    case "change5m": return t.change5m ?? -Infinity;
    case "change1h": return t.change1h ?? -Infinity;
    case "change24h": return t.change24h ?? -Infinity;
    case "age": return t.graduatedAt ?? t.createdAt ?? 0;
    case "holders": return t.holders ?? -1;
    case "risk": return t.risk ?? 999;
    default: return 0;
  }
}

export function filterAndSortTokens(
  rows: Token[],
  opts: { query: string; risk: RiskPass; pad: string | null; namedPads: string[]; sortKey: SortKey; sortDir: SortDir },
): Token[] {
  const q = opts.query.trim().toLowerCase();
  const out = rows.filter((t) => {
    if (!passesRisk(t.risk, opts.risk)) return false;
    if (opts.pad && !inPad(t.launchpad, opts.pad, opts.namedPads)) return false;
    if (q) {
      const hit =
        t.symbol.toLowerCase().includes(q) ||
        t.name.toLowerCase().includes(q) ||
        t.mint.toLowerCase().includes(q) ||
        (t.launchpad || "").toLowerCase().includes(q);
      if (!hit) return false;
    }
    return true;
  });
  if (opts.sortKey === "default") return out;
  const mul = opts.sortDir === "asc" ? 1 : -1;
  return [...out].sort((a, b) => {
    const va = sortMetric(a, opts.sortKey);
    const vb = sortMetric(b, opts.sortKey);
    if (va === vb) return 0;
    return va > vb ? mul : -mul;
  });
}

export function stageBadge(t: Token): { label: string; tone: "fresh" | "stretch" | "migrated" | "verified" | "" } {
  if (t.verified) return { label: "Verified", tone: "verified" };
  if (t.stage === "stretch") return { label: "Stretch", tone: "stretch" };
  if (t.stage === "new") return { label: "New", tone: "fresh" };
  if (t.stage === "migrated" || t.graduatedAt) return { label: "Migrated", tone: "migrated" };
  return { label: "", tone: "" };
}

export function mergePadCounts(primary?: Record<string, number>, rows?: Token[]): Record<string, number> {
  if (primary && Object.keys(primary).length > 0) return primary;
  const out: Record<string, number> = {};
  for (const t of rows || []) {
    if (!t.launchpad) continue;
    out[t.launchpad] = (out[t.launchpad] || 0) + 1;
  }
  return out;
}
