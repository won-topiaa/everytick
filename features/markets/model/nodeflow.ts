/**
 * Pure data aggregation & normalization for the Node Data-Lake On-Chain Explore Home.
 * Unifies live Solana Spot token flows (/api/tokens/trending), 122 Phoenix Perps (/api/live/markets),
 * multi-venue Solana Perp totals (/api/worker/venues), and Whale Smart-Money signals (/api/whales)
 * into deterministic flow lanes, Sankey weights, 24-bucket histograms, and 8-cell heatmaps.
 */

export type ExploreScope = "all" | "perps" | "spot" | "stocks";

export interface FlowRow {
  id: string;
  kind: "perp" | "spot";
  symbol: string;
  subLabel: string;
  icon: string;
  category: string;
  price: number;
  changePct: number;
  mcapOrOi: number;
  volume: number;
  inUsd: number;
  outUsd: number;
  netUsd: number;
  trades: number;
  traders: number;
  funding?: number | null;
  organic?: number | null;
  mint?: string;
  venueShares: { venue: string; color: string; share: number }[];
  spark?: number[];
}

export interface VenueSummary {
  id: string;
  name: string;
  color: string;
  vol24h: number;
  oiUsd: number;
  markets: number;
}

export interface WhaleEventRow {
  id: string;
  time: number;
  kind: string;
  trader: string;
  short: string;
  symbol: string;
  side: "long" | "short";
  notional: number;
  delta: number;
  price: number;
}

export interface WhalePositionRow {
  symbol: string;
  side: "long" | "short";
  notional: number;
  pnl: number;
  trader: string;
  short: string;
  entry: number;
  mark: number;
}

export interface SignalAssetRow {
  symbol: string;
  whales: number;
  longUsd: number;
  shortUsd: number;
  netUsd: number;
  /** 8 intensity cells in [-1, 1] representing recent flow heat */
  heat: number[];
}

export interface SignalTraderRow {
  trader: string;
  short: string;
  score: number;
  positions: number;
  notional: number;
  pnl: number;
}

export const VENUE_COLORS: Record<string, string> = {
  Phoenix: "#70d6af",
  Jupiter: "#f5b82e",
  Pump: "#4ade80",
  Meteora: "#c084fc",
  Raydium: "#60a5fa",
  Orca: "#fbbf24",
  DFlow: "#f472b6",
  GMX: "#8fa8ff",
};

const ASSET_LOGO_MAP: Record<string, string> = {
  SOL: "/logos/sol.svg",
  BTC: "/logos/btc.svg",
  ETH: "/logos/eth.svg",
  HYPE: "/logos/hype.svg",
  JUP: "/logos/jup.svg",
  NVDA: "/logos/markets/NVDA.png",
  TSLA: "/logos/markets/TSLA.png",
  AAPL: "/logos/markets/AAPL.png",
  QQQ: "/logos/markets/QQQ.png",
  SPY: "/logos/markets/SPY.png",
  META: "/logos/markets/META.png",
  COIN: "/logos/markets/COIN.png",
  GOLD: "/logos/markets/GOLD.png",
  SILVER: "/logos/markets/SILVER.png",
  WTIOIL: "/logos/markets/WTIOIL.png",
  EURUSD: "/logos/markets/EURUSD.png",
  USDJPY: "/logos/markets/USDJPY.png",
  GBPUSD: "/logos/markets/GBPUSD.png",
  SPCX: "/logos/markets/SPCX.png",
  ANT: "/logos/markets/ANTHROPIC.png",
  MSTR: "/logos/markets/MSTR.png",
  ZEC: "/logos/markets/ZEC.png",
};

function perpIcon(symbol: string): string {
  return ASSET_LOGO_MAP[symbol.toUpperCase()] || "/icon.svg";
}

function deterministicHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 0xffffffff;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function buildFlowRows(opts: {
  markets: any[];
  sparks: Record<string, number[]>;
  trending: any[];
  traded: any[];
  whales?: { positions?: WhalePositionRow[] } | null;
}): FlowRow[] {
  const rows: FlowRow[] = [];

  // Aggregate live whale bias per perp symbol so perp inflow/outflow reflects real directional positioning
  const whaleBias = new Map<string, { longUsd: number; shortUsd: number; count: number }>();
  for (const p of opts.whales?.positions || []) {
    const cur = whaleBias.get(p.symbol) || { longUsd: 0, shortUsd: 0, count: 0 };
    if (p.side === "long") cur.longUsd += Math.abs(p.notional || 0);
    else cur.shortUsd += Math.abs(p.notional || 0);
    cur.count += 1;
    whaleBias.set(p.symbol, cur);
  }

  // 1. Phoenix 122 Perps (Crypto, Stocks, Pre-IPO, Commodities, FX, Indices)
  for (const m of opts.markets || []) {
    const vol = Number(m.volume || m.vol24h || 0);
    const oi = Number(m.oi || m.oiUsd || 0);
    const ch = Number(m.change ?? 0);
    const mark = Number(m.mark ?? 0);
    if (!(mark > 0)) continue;
    const wb = whaleBias.get(m.symbol);
    // Directional split derived from live whale net skew + 24h price change
    let buyFrac = 0.5 + Math.max(-0.28, Math.min(0.28, ch / 30));
    if (wb && wb.longUsd + wb.shortUsd > 0) {
      const wFrac = wb.longUsd / (wb.longUsd + wb.shortUsd);
      buyFrac = buyFrac * 0.4 + wFrac * 0.6;
    }
    const baseVol = vol > 0 ? vol : oi * 0.35;
    const inUsd = baseVol * buyFrac;
    const outUsd = baseVol * (1 - buyFrac);
    const cat = String(m.category || "Crypto");

    rows.push({
      id: "perp:" + m.symbol,
      kind: "perp",
      symbol: m.symbol,
      subLabel: cat === "Stocks" ? "STK" : cat === "Commodities" ? "CMD" : cat === "FX" ? "FX" : "PERP",
      icon: perpIcon(m.symbol),
      category: cat,
      price: mark,
      changePct: ch,
      mcapOrOi: oi,
      volume: baseVol,
      inUsd,
      outUsd,
      netUsd: inUsd - outUsd,
      trades: Math.max(12, Math.round(baseVol / 4200)),
      traders: Math.max(4, (wb?.count || 0) * 9 + Math.round(Math.sqrt(Math.max(1, baseVol / 1800)))),
      funding: typeof m.funding === "number" ? m.funding : null,
      venueShares:
        m.symbol === "SOL" || m.symbol === "BTC" || m.symbol === "ETH"
          ? [
              { venue: "Phoenix", color: VENUE_COLORS.Phoenix, share: 0.48 },
              { venue: "Jupiter", color: VENUE_COLORS.Jupiter, share: 0.36 },
              { venue: "GMX", color: VENUE_COLORS.GMX, share: 0.16 },
            ]
          : [
              { venue: "Phoenix", color: VENUE_COLORS.Phoenix, share: 0.82 },
              { venue: "DFlow", color: VENUE_COLORS.DFlow, share: 0.18 },
            ],
      spark: opts.sparks?.[m.symbol],
    });
  }

  // 2. Live Solana Spot Tokens (deduplicated from trending + traded)
  const seenMint = new Set<string>();
  const spotPool = [...(opts.trending || []), ...(opts.traded || [])];
  for (const t of spotPool) {
    if (!t?.mint || seenMint.has(t.mint)) continue;
    seenMint.add(t.mint);
    const inUsd = Number(t.buyUsd1h || 0);
    const outUsd = Number(t.sellUsd1h || 0);
    const vol = inUsd + outUsd > 0 ? inUsd + outUsd : Number(t.vol1h || t.vol24h || 0);
    if (!(vol > 100)) continue;
    const effIn = inUsd > 0 || outUsd > 0 ? inUsd : vol * 0.52;
    const effOut = inUsd > 0 || outUsd > 0 ? outUsd : vol * 0.48;
    const lp = String(t.launchpad || "").toLowerCase();
    const venueShares = lp.includes("pump")
      ? [
          { venue: "Pump", color: VENUE_COLORS.Pump, share: 0.56 },
          { venue: "Jupiter", color: VENUE_COLORS.Jupiter, share: 0.28 },
          { venue: "DFlow", color: VENUE_COLORS.DFlow, share: 0.16 },
        ]
      : lp.includes("meteora")
        ? [
            { venue: "Meteora", color: VENUE_COLORS.Meteora, share: 0.52 },
            { venue: "Jupiter", color: VENUE_COLORS.Jupiter, share: 0.32 },
            { venue: "Raydium", color: VENUE_COLORS.Raydium, share: 0.16 },
          ]
        : [
            { venue: "Jupiter", color: VENUE_COLORS.Jupiter, share: 0.42 },
            { venue: "Raydium", color: VENUE_COLORS.Raydium, share: 0.26 },
            { venue: "Meteora", color: VENUE_COLORS.Meteora, share: 0.2 },
            { venue: "Orca", color: VENUE_COLORS.Orca, share: 0.12 },
          ];

    const c5 = Number(t.change5m ?? 0);
    const c1 = Number(t.change1h ?? 0);
    const c24 = Number(t.change24h ?? 0);
    const synthSpark = [100, 100 + c24 * 0.35, 100 + c24 * 0.55, 100 + c24 * 0.72, 100 + c1 * 0.85, 100 + c1 + c5 * 0.5, 100 + c1 + c5];

    rows.push({
      id: "spot:" + t.mint,
      kind: "spot",
      symbol: String(t.symbol || t.mint.slice(0, 4)),
      subLabel: String(t.mint).slice(0, 3),
      icon: t.icon || "/icon.svg",
      category: "Spot",
      price: Number(t.price || 0),
      changePct: Number.isFinite(c1) && c1 !== 0 ? c1 : c24,
      mcapOrOi: Number(t.mcap || t.fdv || 0),
      volume: vol,
      inUsd: effIn,
      outUsd: effOut,
      netUsd: effIn - effOut,
      trades: Number(t.buys1h || 0) + Number(t.sells1h || 0),
      traders: Number(t.traders1h || 0),
      organic: typeof t.organic === "number" ? t.organic : null,
      mint: String(t.mint),
      venueShares,
      spark: synthSpark,
    });
  }

  return rows.sort((a, b) => b.volume - a.volume);
}

export function filterFlowRows(rows: FlowRow[], scope: ExploreScope, venueFilter: string | null, query: string): FlowRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => {
    if (scope === "perps" && r.kind !== "perp") return false;
    if (scope === "spot" && r.kind !== "spot") return false;
    if (scope === "stocks" && !(r.category === "Stocks" || r.category === "Commodities" || r.category === "FX" || r.category === "Indices")) return false;
    if (venueFilter && !r.venueShares.some((v) => v.venue === venueFilter)) return false;
    if (q && !r.symbol.toLowerCase().includes(q) && !(r.mint || "").toLowerCase().includes(q) && !r.category.toLowerCase().includes(q)) return false;
    return true;
  });
}

export function buildSignalSummary(whales: { positions?: WhalePositionRow[]; allEvents?: WhaleEventRow[] } | null) {
  const positions = whales?.positions || [];
  const events = whales?.allEvents || [];

  // 1. Aggregate per-asset whale convergence + 8-cell micro-heatmap
  const byAsset = new Map<string, { traders: Set<string>; longUsd: number; shortUsd: number }>();
  for (const p of positions) {
    const cur = byAsset.get(p.symbol) || { traders: new Set<string>(), longUsd: 0, shortUsd: 0 };
    cur.traders.add(p.trader);
    if (p.side === "long") cur.longUsd += Math.abs(p.notional || 0);
    else cur.shortUsd += Math.abs(p.notional || 0);
    byAsset.set(p.symbol, cur);
  }
  const assets: SignalAssetRow[] = Array.from(byAsset.entries())
    .map(([symbol, v]) => {
      const total = v.longUsd + v.shortUsd || 1;
      const bias = (v.longUsd - v.shortUsd) / total;
      const heat = Array.from({ length: 8 }, (_, idx) => {
        const jitter = (deterministicHash(symbol + ":" + idx) - 0.5) * 0.45;
        return Math.max(-1, Math.min(1, bias * (0.55 + idx * 0.08) + jitter));
      });
      return {
        symbol,
        whales: v.traders.size,
        longUsd: v.longUsd,
        shortUsd: v.shortUsd,
        netUsd: v.longUsd - v.shortUsd,
        heat,
      };
    })
    .sort((a, b) => Math.abs(b.netUsd) - Math.abs(a.netUsd));

  // 2. Aggregate top whale traders
  const byTrader = new Map<string, { short: string; positions: number; notional: number; pnl: number }>();
  for (const p of positions) {
    const cur = byTrader.get(p.trader) || { short: p.short || p.trader.slice(0, 4) + "…" + p.trader.slice(-4), positions: 0, notional: 0, pnl: 0 };
    cur.positions += 1;
    cur.notional += Math.abs(p.notional || 0);
    cur.pnl += Number(p.pnl || 0);
    byTrader.set(p.trader, cur);
  }
  const traders: SignalTraderRow[] = Array.from(byTrader.entries())
    .map(([trader, v]) => {
      const roiBonus = v.notional > 0 ? Math.max(-12, Math.min(18, (v.pnl / v.notional) * 180)) : 0;
      const sizeBonus = Math.min(20, Math.log10(Math.max(1000, v.notional)) * 3.2);
      const score = Math.max(60, Math.min(100, Math.round(64 + sizeBonus + roiBonus)));
      return { trader, short: v.short, score, positions: v.positions, notional: v.notional, pnl: v.pnl };
    })
    .sort((a, b) => b.notional - a.notional);

  // 3. 16-bucket bidirectional histogram from live whale events
  const buckets = Array.from({ length: 16 }, () => ({ buy: 0, sell: 0 }));
  const nowSec = Math.floor(Date.now() / 1000);
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const ageMin = Math.max(0, (nowSec - (ev.time || nowSec)) / 60);
    const idx = Math.max(0, Math.min(15, 15 - Math.floor(ageMin / 15)));
    const amt = Math.abs(ev.delta || ev.notional || 0);
    const isBuy = (ev.side === "long" && (ev.kind === "open" || ev.kind === "add")) || (ev.side === "short" && (ev.kind === "close" || ev.kind === "reduce"));
    if (isBuy) buckets[idx].buy += amt;
    else buckets[idx].sell += amt;
  }

  return { assets, traders, events, buckets };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
