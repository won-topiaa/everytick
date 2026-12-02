import type { BubbleMap } from "@/features/asset/model/bubbles";
import type { LargeTrade } from "@/features/asset/model/largetrades";
import type { WalletTag } from "@/features/workspace/wallettags";

export interface PresetToken {
  symbol: string;
  name: string;
  mint: string;
  decimals: number;
}

export const FLOOR_TOKENS: readonly PresetToken[] = [
  { symbol: "SOL", name: "Solana", mint: "So11111111111111111111111111111111111111112", decimals: 9 },
  { symbol: "WIF", name: "dogwifhat", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", decimals: 6 },
  { symbol: "BONK", name: "Bonk", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", decimals: 5 },
  { symbol: "PENGU", name: "Pudgy Penguins", mint: "2zMMhcVQEXDtdECLnfKX759fD7p5c46542jE1t4pump", decimals: 6 },
  { symbol: "FARTCOIN", name: "Fartcoin", mint: "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump", decimals: 6 },
  { symbol: "JUP", name: "Jupiter", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", decimals: 6 },
  { symbol: "TRUMP", name: "OFFICIAL TRUMP", mint: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN", decimals: 6 },
  { symbol: "JLP", name: "Jupiter LP", mint: "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4", decimals: 6 },
];

export interface CuratedWallet {
  address: string;
  name: string;
  handle: string;
  role: "KOL" | "SMART" | "WHALE";
}

/** Well-known public Solana trader & ecosystem wallets (users can add unlimited custom tags alongside). */
export const CURATED_KOLS: readonly CuratedWallet[] = [
  { address: "AVAZvHLR2PcWpDf8BXY4rVxNHYRBytycHkcB5z5QNXYm", name: "Ansem", handle: "@blknoiz06", role: "KOL" },
  { address: "suqh5sHtr8HyJ7q8scBimULPkPpA557prMG47xCHQfK", name: "Cupsey", handle: "@cupseyy", role: "KOL" },
  { address: "4Be9CvxqHW6BYiRAxW9Q3xu1ycTMWaL5z8NX4HR3ha7t", name: "Mitch", handle: "@idrawline", role: "KOL" },
  { address: "CyaE1VxvBrahnPWkqm5VsdCvyS2QmNht2UFrKJHga54o", name: "Cented", handle: "@Cented7", role: "KOL" },
  { address: "8rvAsDKeAcMtEki2cX2T1F5w2J7f7L7cY9T1V4E1sP2a", name: "Gake", handle: "@Ga__ke", role: "SMART" },
  { address: "DNfuF1L62WWyW3pNakVkyGGFzVVhj4Yr52jSmdTyeBHm", name: "Gake Alt", handle: "@Ga__ke", role: "SMART" },
];

const CURATED_BY_ADDR = new Map(CURATED_KOLS.map((k) => [k.address, k]));

export interface ResolvedIdentity {
  label: string;
  role: "TAGGED" | "KOL" | "SMART" | "WHALE";
  handle: string | null;
  short: string;
}

export function shortAddr(addr: string): string {
  if (!addr || addr.length < 10) return addr || "—";
  return addr.slice(0, 4) + "…" + addr.slice(-4);
}

export function resolveWallet(addr: string, userTags: readonly WalletTag[]): ResolvedIdentity {
  const custom = userTags.find((t) => t.address === addr);
  if (custom) {
    return { label: custom.name, role: "TAGGED", handle: null, short: shortAddr(addr) };
  }
  const kol = CURATED_BY_ADDR.get(addr);
  if (kol) {
    return { label: kol.name, role: kol.role, handle: kol.handle, short: shortAddr(addr) };
  }
  return { label: shortAddr(addr), role: "WHALE", handle: null, short: shortAddr(addr) };
}

export interface CabalVerdict {
  tag: string;
  headline: string;
  tone: "ok" | "warn" | "bad";
  bundlePct: number;
}

export function computeVerdict(bubbles: BubbleMap | null, devPct: number | null, top10Pct: number | null): CabalVerdict {
  const topCluster = bubbles?.clusters?.[0] ?? null;
  const totalClusterShare = bubbles ? bubbles.clusters.reduce((s, c) => s + c.share, 0) : 0;
  const bundlePct = Math.round(totalClusterShare * 100);
  const bigPct = topCluster ? Math.round(topCluster.share * 100) : 0;

  if (bigPct >= 25 || bundlePct >= 35) {
    return {
      tag: "CABAL",
      headline: `${bigPct}% in 1 bundle`,
      tone: "bad",
      bundlePct,
    };
  }
  if ((devPct != null && devPct >= 8) || (top10Pct != null && top10Pct >= 45) || bundlePct >= 15) {
    return {
      tag: "WATCH",
      headline: bundlePct > 0 ? `${bundlePct}% clustered` : `Top 10 hold ${Math.round(top10Pct || 0)}%`,
      tone: "warn",
      bundlePct,
    };
  }
  if (bubbles && bubbles.read > 0) {
    return {
      tag: "CLEAN CULT",
      headline: bundlePct > 0 ? `${bundlePct}% linked · dispersed` : `0% bundled · ${bubbles.read} scanned`,
      tone: "ok",
      bundlePct,
    };
  }
  return {
    tag: "SCANNING",
    headline: "Reading holder graph",
    tone: "ok",
    bundlePct: 0,
  };
}

export interface FlowStem {
  buy: number;
  sell: number;
}

/** Aggregates recent trades into 36 crisp time buckets for the Obzidian bidirectional stem flow pane. */
export function buildFlowStems(trades: readonly LargeTrade[], buckets = 36): FlowStem[] {
  const out: FlowStem[] = Array.from({ length: buckets }, () => ({ buy: 0, sell: 0 }));
  if (!trades.length) return out;
  const times = trades.map((t) => t.time);
  const maxT = Math.max(...times);
  const minT = Math.min(...times);
  const span = Math.max(60_000, maxT - minT);

  for (const t of trades) {
    const pos = Math.max(0, Math.min(buckets - 1, Math.floor(((t.time - minT) / span) * (buckets - 1))));
    if (t.side === "buy") out[pos].buy += t.usd;
    else out[pos].sell += t.usd;
  }
  return out;
}

export interface DotCell {
  level: 0 | 1 | 2 | 3; // 0 = off, 1 = dim, 2 = mint active, 3 = white convergence spike
}

/** Builds a 24-column × 4-row LED dot-matrix heatmap from live wallet trades. */
export function buildConvergenceDots(
  trades: readonly { time: number; side: "buy" | "sell"; usd: number }[],
  cols = 24,
  rows = 4,
): DotCell[][] {
  const grid: DotCell[][] = Array.from({ length: rows }, () =>
    Array.from({ length: cols }, () => ({ level: 0 as const })),
  );
  if (!trades.length) return grid;

  const times = trades.map((t) => t.time);
  const maxT = Math.max(...times);
  const minT = Math.min(...times);
  const span = Math.max(60_000, maxT - minT);

  const counts = new Array<number>(cols).fill(0);
  const buys = new Array<number>(cols).fill(0);
  for (const t of trades) {
    const c = Math.max(0, Math.min(cols - 1, Math.floor(((t.time - minT) / span) * (cols - 1))));
    counts[c] += 1;
    if (t.side === "buy") buys[c] += 1;
  }
  const maxCount = Math.max(1, ...counts);

  for (let c = 0; c < cols; c++) {
    const intensity = counts[c];
    if (intensity === 0) continue;
    const height = Math.max(1, Math.min(rows, Math.ceil((intensity / maxCount) * rows)));
    const isBuyDominant = buys[c] >= intensity / 2;
    for (let h = 0; h < height; h++) {
      const r = rows - 1 - h;
      const isPeak = h === height - 1 && intensity >= Math.max(2, maxCount * 0.8) && isBuyDominant;
      grid[r][c] = { level: isPeak ? 3 : isBuyDominant ? 2 : 1 };
    }
  }
  return grid;
}
