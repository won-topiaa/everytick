import { passesRisk, type RiskPass } from "../../workspace/tokencols.ts";
import { inPad } from "./tokenpads.ts";
import type { Token } from "../server/tokens.ts";

export type ExplorerTab =
  | "all"
  | "bluechip"
  | "trending"
  | "traded"
  | "defi"
  | "lst"
  | "memes"
  | "verified"
  | "migrated"
  | "stretch"
  | "fresh";

export const EXPLORER_TABS: readonly { key: ExplorerTab; label: string; hint: string }[] = [
  { key: "all", label: "All", hint: "Every active Solana spot token" },
  { key: "bluechip", label: "Blue Chip", hint: "Major Solana ecosystem leaders" },
  { key: "trending", label: "Trending", hint: "Highest momentum right now" },
  { key: "traded", label: "Top Vol", hint: "Highest 24h spot volume" },
  { key: "defi", label: "DeFi", hint: "DEXs, lending, oracles & infra" },
  { key: "lst", label: "LST & Stables", hint: "Liquid staking & stablecoins" },
  { key: "memes", label: "Memes", hint: "Memecoins & launchpad tokens" },
  { key: "verified", label: "Verified", hint: "Jupiter-verified Solana tokens" },
  { key: "migrated", label: "Migrated", hint: "Recently graduated to DEX" },
  { key: "stretch", label: "Final Stretch", hint: "Bonding curve near graduation" },
  { key: "fresh", label: "New", hint: "Brand-new on-chain launches" },
];

export const SOLANA_MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const BLUECHIP_SYMS = new Set([
  "SOL", "WSOL", "JUP", "RAY", "JTO", "PYTH", "WIF", "BONK", "PENGU", "TRUMP",
  "FARTCOIN", "POPCAT", "KMNO", "DRIFT", "HNT", "RENDER", "RNDR", "W", "ORCA",
  "MET", "TNSR", "CLOUD", "MEW", "BOME", "SPX", "WBTC", "WETH", "CBBTC", "TBTC",
  "USDC", "USDT", "PYUSD", "USDS", "JITOSOL", "MSOL", "JUPSOL", "INF", "GRASS",
  "AI16Z", "VIRTUAL", "ZEREBRO", "PNUT", "GOAT", "GIGA",
]);

const DEFI_SYMS = new Set([
  "JUP", "RAY", "ORCA", "KMNO", "DRIFT", "JTO", "PYTH", "MNDE", "CLOUD", "TNSR",
  "MET", "STEP", "SRM", "SLND", "HNT", "MOBILE", "IOT", "W", "ZEUS", "DBR",
  "PARCL", "PRCL", "SHDW", "NOS", "IO", "GRASS", "SAROS", "SNS", "MPLX", "HONEY",
  "HXD", "RENDER", "RNDR", "FIDA", "RAY", "MNGO", "GENE", "DUST", "SBR", "PORT",
  "TULIP", "SUNNY", "MER", "AURY", "ATLAS", "POLIS", "HXRO", "SHFL", "BLZE",
  "SONIC", "DEEP", "NS", "SEND", "ORE", "LAVA",
]);

const LST_STABLE_SYMS = new Set([
  "USDC", "USDT", "PYUSD", "USDS", "USDE", "USDG", "EURC", "FDUSD", "DAI",
  "UXD", "USDH", "AUSD", "SUSD", "HYUSD", "SHYUSD", "XSOL",
  "JITOSOL", "MSOL", "BSOL", "INF", "JUPSOL", "DSOL", "HSOL", "VSOL", "STSOL",
  "BONKSOL", "BBSOL", "BNSOL", "HUBSOL", "PICOSOL", "COMPASSSOL", "DFDVSOL",
  "STKESOL", "LAINESOL", "EDGESOL", "STRONGSOL", "LANTERNSOL", "CGNTSOL", "PSOL",
]);

const MEME_SYMS = new Set([
  "BONK", "WIF", "POPCAT", "PENGU", "FARTCOIN", "MEW", "BOME", "PNUT", "MOODENG",
  "GOAT", "GIGA", "SPX", "ACT", "CHILLGUY", "TRUMP", "MELANIA", "AI16Z", "FWOG",
  "MICHI", "PONKE", "SLERF", "MYRO", "RETARDIO", "AURA", "USELESS", "LAUNCHCOIN",
  "WEN", "SAMO", "SILLY", "BILLY", "MOTHER", "DADDY", "MUMU", "SCF", "LOCKIN",
  "SIGMA", "ZEREBRO", "GRIFFAIN", "ALCH", "VINE", "JELLYJELLY", "HOUSE", "TROLL",
]);

const MEME_PADS = new Set([
  "pump.fun", "pumpswap", "letsbonk.fun", "met-dbc", "raydium-launchlab",
  "moonshot", "moonit", "bags.fun", "stonkfun", "jup-studio", "Believe",
]);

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

function dedupeAll(pulse: PulseFeed | null, trending: TrendingFeed | null): Token[] {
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

const symUp = (t: Token) => (t.symbol || "").trim().toUpperCase();

export function isLstOrStable(t: Token): boolean {
  const s = symUp(t);
  if (LST_STABLE_SYMS.has(s)) return true;
  if (t.verified && (/SOL$/.test(s) && s.length > 3 && s.length <= 10)) return true;
  if (t.verified && /USD/.test(s) && t.price != null && t.price >= 0.95 && t.price <= 1.05) return true;
  return false;
}

export function isBlueChip(t: Token): boolean {
  const s = symUp(t);
  if (BLUECHIP_SYMS.has(s)) return true;
  return Boolean(t.verified && (t.mcap ?? 0) >= 25_000_000 && (t.liquidity ?? 0) >= 25_000 && (t.vol24h ?? 0) >= 1_000);
}

export function isDefi(t: Token): boolean {
  const s = symUp(t);
  if (DEFI_SYMS.has(s)) return true;
  if (t.verified && !isLstOrStable(t) && !MEME_SYMS.has(s) && !t.launchpad) {
    const nm = (t.name || "").toLowerCase();
    if (/\b(protocol|finance|swap|lend|dex|network|oracle|dao|staking|bridge|markets|exchange)\b/.test(nm)) return true;
  }
  return false;
}

export function isMeme(t: Token): boolean {
  const s = symUp(t);
  if (isLstOrStable(t) || DEFI_SYMS.has(s)) return false;
  if (MEME_SYMS.has(s)) return true;
  if (t.launchpad && MEME_PADS.has(t.launchpad)) return true;
  if (t.stage === "new" || t.stage === "stretch" || t.stage === "migrated") return true;
  return false;
}

export function isExplorerTab(v: unknown): v is ExplorerTab {
  return typeof v === "string" && EXPLORER_TABS.some((t) => t.key === v);
}

export function isSortKey(v: unknown): v is SortKey {
  return typeof v === "string" && ["default", "mcap", "vol24h", "liquidity", "change5m", "change1h", "change24h", "age", "holders", "risk"].includes(v);
}

export function compactCount(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 10_000) return (n / 1_000).toFixed(1).replace(/\.0$/, "") + "K";
  if (n >= 1_000) return (n / 1_000).toFixed(1).replace(/\.0$/, "") + "K";
  return String(n);
}

export function isLaunchpadTab(tab: ExplorerTab): boolean {
  return tab === "all" || tab === "memes" || tab === "fresh" || tab === "stretch" || tab === "migrated";
}

/** Combine pulse and trending feeds into a single deduplicated row list for the selected tab. */
export function mergeExplorerRows(tab: ExplorerTab, pulse: PulseFeed | null, trending: TrendingFeed | null): Token[] {
  if (tab === "trending") return trending?.trending ?? [];
  if (tab === "traded") return trending?.traded ?? [];
  if (tab === "verified") return trending?.verified ?? [];
  if (tab === "fresh") return pulse?.fresh ?? [];
  if (tab === "stretch") return pulse?.stretch ?? [];
  if (tab === "migrated") return pulse?.migrated ?? [];

  const all = dedupeAll(pulse, trending);
  if (tab === "bluechip") return all.filter(isBlueChip);
  if (tab === "defi") return all.filter(isDefi);
  if (tab === "lst") return all.filter(isLstOrStable);
  if (tab === "memes") return all.filter(isMeme);
  return all;
}

export function categoryCounts(pulse: PulseFeed | null, trending: TrendingFeed | null): Record<ExplorerTab, number> {
  const all = dedupeAll(pulse, trending);
  return {
    all: all.length,
    bluechip: all.filter(isBlueChip).length,
    trending: trending?.trending?.length ?? 0,
    traded: trending?.traded?.length ?? 0,
    defi: all.filter(isDefi).length,
    lst: all.filter(isLstOrStable).length,
    memes: all.filter(isMeme).length,
    verified: trending?.verified?.length ?? 0,
    migrated: pulse?.migrated?.length ?? 0,
    stretch: pulse?.stretch?.length ?? 0,
    fresh: pulse?.fresh?.length ?? 0,
  };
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

/**
 * Rejects spoofed-MCap / dead-volume rug-bait tokens (e.g. Raydium LaunchLab tokens showing
 * $973B market cap with $852 liquidity and $0 volume from a single wash print).
 */
export function isSuspiciousRugMcap(t: Token): boolean {
  if (t.verified) return false;
  const mcap = t.mcap ?? 0;
  const liq = t.liquidity ?? 0;
  const vol = Math.max(t.vol24h ?? 0, t.vol1h ?? 0);
  if (mcap > 100_000_000_000) return true;
  if (mcap > 1_000_000 && mcap / Math.max(1, liq) > 350) return true;
  if (mcap > 5_000_000 && vol < 250) return true;
  // Dead/drained rug pool (e.g. $0.0 liquidity and -100% 24h after an earlier wash-volume burst)
  if ((t.change24h ?? 0) <= -95 && liq < 10_000) return true;
  if (liq < 500 && (t.price == null || t.price <= 0)) return true;
  return false;
}

export function filterAndSortTokens(
  rows: Token[],
  opts: { query: string; risk: RiskPass; pad: string | null; namedPads: string[]; sortKey: SortKey; sortDir: SortDir; allowUnlisted?: boolean },
): Token[] {
  const q = opts.query.trim().toLowerCase();
  const out = rows.filter((t) => {
    if (!q && isSuspiciousRugMcap(t)) return false;
    if (!q && !opts.allowUnlisted && !t.verified) {
      const liq = t.liquidity ?? 0;
      const vol = Math.max(t.vol24h ?? 0, t.vol1h ?? 0);
      if (liq < 1_000 || (liq < 2_500 && vol < 500)) return false;
    }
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
