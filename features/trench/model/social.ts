/**
 * Pure models for:
 *   1. Real-Time KOL / Smart-Money Wallet Tracker (powered by /api/tokens/wallets/stream + /api/whales)
 *   2. Real X Callout & Catalyst Feed (parsed verbatim from live token socials.twitter + /api/worker/news/front)
 * ZERO fabricated tweets, ZERO fake influencer names.
 */
import type { TrenchAsset } from "./trench";

export interface TrackedWallet {
  address: string;
  label: string;
  tag: "KOL" | "Smart Money" | "Whale" | "Custom";
  notionalUsd?: number;
  pnlUsd?: number;
}

export interface LiveWalletMoveEvent {
  id: string;
  wallet: string;
  label: string;
  tag: TrackedWallet["tag"];
  kind: "bought" | "sold" | "swapped" | "received" | "sent";
  mint: string | null;
  symbol: string;
  amount: number;
  sol: number;
  usd: number;
  price: number | null;
  sig: string;
  time: number;
}

export interface XCalloutItem {
  mint: string;
  symbol: string;
  name: string;
  icon: string | null;
  handle: string;      // e.g. "@QuantusNetwork"
  url: string;         // exact x.com / twitter.com URL from token metadata
  isStatusPost: boolean;
  assetClass: TrenchAsset["assetClass"];
  mcap: number | null;
  price: number | null;
  change1h: number | null;
  change24h: number | null;
  vol1h: number;
  buyUsd1h: number;
  sellUsd1h: number;
  holders: number | null;
  netBuyers5m: number;
  createdAt: number | null;
  asset: TrenchAsset;
}

export interface NewsCatalystItem {
  id: string;
  title: string;
  source: string;
  url: string;
  time: number;
  topic: string;
  markets: string[];
}

const SOLANA_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaAddress(addr: string): boolean {
  return SOLANA_ADDR.test(addr.trim());
}

/** Extracts real @handle and status-post flag from a live x.com / twitter.com URL. */
export function parseXUrl(raw: string | undefined | null): { handle: string; url: string; isStatusPost: boolean } | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^https?:\/\/(www\.)?(x\.com|twitter\.com)\//i.test(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    const parts = u.pathname.split("/").filter(Boolean);
    if (!parts.length) return null;
    const first = parts[0];
    if (first === "i" && parts[1] === "communities" && parts[2]) {
      return { handle: "X Community", url: trimmed, isStatusPost: false };
    }
    if (first === "search" || first === "intent" || first === "hashtag" || first === "home") return null;
    const isStatusPost = parts[1]?.toLowerCase() === "status" && Boolean(parts[2]);
    return {
      handle: "@" + first.replace(/^@/, ""),
      url: trimmed,
      isStatusPost,
    };
  } catch {
    return null;
  }
}

/** Builds a deduplicated, real-time X Callout feed strictly from live tokens carrying real X/Twitter URLs. */
export function buildXCalloutFeed(assets: TrenchAsset[], watchedHandles: string[] = []): XCalloutItem[] {
  const watchSet = new Set(watchedHandles.map((h) => h.trim().toLowerCase().replace(/^@/, "")).filter(Boolean));
  const seen = new Set<string>();
  const out: XCalloutItem[] = [];

  for (const a of assets) {
    if (!a.mint || seen.has(a.mint)) continue;
    const parsed = parseXUrl(a.socials?.twitter);
    if (!parsed) continue;
    seen.add(a.mint);
    out.push({
      mint: a.mint,
      symbol: a.symbol,
      name: a.name,
      icon: a.icon,
      handle: parsed.handle,
      url: parsed.url,
      isStatusPost: parsed.isStatusPost,
      assetClass: a.assetClass,
      mcap: a.mcap,
      price: a.price,
      change1h: a.change1h,
      change24h: a.change24h,
      vol1h: a.vol1h,
      buyUsd1h: a.buyUsd1h ?? 0,
      sellUsd1h: a.sellUsd1h ?? 0,
      holders: a.holders,
      netBuyers5m: a.netBuyers5m ?? 0,
      createdAt: a.createdAt,
      asset: a,
    });
  }

  return out.sort((a, b) => {
    const aWatched = watchSet.has(a.handle.toLowerCase().replace(/^@/, "")) ? 1 : 0;
    const bWatched = watchSet.has(b.handle.toLowerCase().replace(/^@/, "")) ? 1 : 0;
    if (bWatched !== aWatched) return bWatched - aWatched;
    // Direct tweet/status launches + active 1h volume rank first
    const scoreA = (a.isStatusPost ? 50_000 : 0) + a.vol1h + a.netBuyers5m * 800;
    const scoreB = (b.isStatusPost ? 50_000 : 0) + b.vol1h + b.netBuyers5m * 800;
    return scoreB - scoreA;
  });
}

export interface WhalePositionRow {
  trader?: string;
  short?: string;
  notional?: number;
  pnl?: number;
}

export function extractTopSmartWallets(whales: { positions?: WhalePositionRow[] } | null, limit = 12): TrackedWallet[] {
  const byTrader = new Map<string, { short: string; notional: number; pnl: number }>();
  for (const p of whales?.positions || []) {
    if (!p?.trader || !isValidSolanaAddress(String(p.trader))) continue;
    const trader = String(p.trader);
    const cur = byTrader.get(trader) || { short: String(p.short || trader.slice(0, 4) + "…" + trader.slice(-4)), notional: 0, pnl: 0 };
    cur.notional += Math.abs(Number(p.notional || 0));
    cur.pnl += Number(p.pnl || 0);
    byTrader.set(trader, cur);
  }
  return Array.from(byTrader.entries())
    .sort((a, b) => b[1].notional - a[1].notional)
    .slice(0, limit)
    .map(([address, v], idx) => ({
      address,
      label: `Smart #${idx + 1} (${v.short})`,
      tag: v.pnl > 10_000 ? "Smart Money" : "Whale",
      notionalUsd: v.notional,
      pnlUsd: v.pnl,
    }));
}
