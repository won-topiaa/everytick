import type { Pos } from "./account";
import type { Book, MarketRow } from "../useLive";
import type { Bar } from "../../charts/server/bars";

export interface BasketLegDef {
  symbol: string;
  /** Target notional weight (all legs sum to 1.0) */
  weight: number;
  /** Fixed reference price used to derive constant index unit shares at base 1000 */
  anchor: number;
}

export interface BasketDef {
  symbol: string;
  name: string;
  blurb: string;
  legs: readonly BasketLegDef[];
  dp: number;
  tick: number;
}

export const BASKET_BASE_INDEX = 1000;

/**
 * Solana Money-Lego Synthetic Indices & Baskets.
 * Every basket has <= 5 legs so all constituent perpetual orders fit inside a single atomic Jito bundle
 * (All-or-Nothing execution with zero partial-leg skew).
 */
export const BASKETS: readonly BasketDef[] = [
  {
    symbol: "ET100",
    name: "US Tech 100 Index",
    blurb: "24/7 Nasdaq-100 synthetic index (QQQ 50% · NVDA 20% · AAPL 15% · MSFT 15%)",
    dp: 2,
    tick: 0.05,
    legs: [
      { symbol: "QQQ", weight: 0.5, anchor: 649.88 },
      { symbol: "NVDA", weight: 0.2, anchor: 149.43 },
      { symbol: "AAPL", weight: 0.15, anchor: 358.98 },
      { symbol: "MSFT", weight: 0.15, anchor: 494.87 },
    ],
  },
  {
    symbol: "MAG5",
    name: "Magnificent 5 Tech",
    blurb: "Mega-cap AI & Big Tech basket (NVDA 25% · AAPL 20% · MSFT 20% · META 17.5% · TSLA 17.5%)",
    dp: 2,
    tick: 0.05,
    legs: [
      { symbol: "NVDA", weight: 0.25, anchor: 149.43 },
      { symbol: "AAPL", weight: 0.2, anchor: 358.98 },
      { symbol: "MSFT", weight: 0.2, anchor: 494.87 },
      { symbol: "META", weight: 0.175, anchor: 626.92 },
      { symbol: "TSLA", weight: 0.175, anchor: 399.81 },
    ],
  },
  {
    symbol: "AI5",
    name: "AI & Compute Leaders",
    blurb: "Pure-play AI silicon & software (NVDA 30% · AMD 20% · AVGO 20% · PLTR 15% · ARM 15%)",
    dp: 2,
    tick: 0.05,
    legs: [
      { symbol: "NVDA", weight: 0.3, anchor: 149.43 },
      { symbol: "AMD", weight: 0.2, anchor: 422.41 },
      { symbol: "AVGO", weight: 0.2, anchor: 312.94 },
      { symbol: "PLTR", weight: 0.15, anchor: 171.98 },
      { symbol: "ARM", weight: 0.15, anchor: 171.28 },
    ],
  },
  {
    symbol: "SEMI4",
    name: "Semiconductor Index",
    blurb: "Global foundry & chip leaders (NVDA 35% · TSM 25% · ASML 20% · AMD 20%)",
    dp: 2,
    tick: 0.05,
    legs: [
      { symbol: "NVDA", weight: 0.35, anchor: 149.43 },
      { symbol: "TSM", weight: 0.25, anchor: 352.94 },
      { symbol: "ASML", weight: 0.2, anchor: 1324.0 },
      { symbol: "AMD", weight: 0.2, anchor: 422.41 },
    ],
  },
  {
    symbol: "METALS",
    name: "Precious Metals Index",
    blurb: "24/7 Gold & Silver composite (GOLD 65% · SILVER 35%)",
    dp: 2,
    tick: 0.05,
    legs: [
      { symbol: "GOLD", weight: 0.65, anchor: 3656.2 },
      { symbol: "SILVER", weight: 0.35, anchor: 43.772 },
    ],
  },
  {
    symbol: "COMMOD4",
    name: "Macro Commodities",
    blurb: "Hard-asset basket (GOLD 40% · WTIOIL 30% · SILVER 15% · COPPER 15%)",
    dp: 2,
    tick: 0.05,
    legs: [
      { symbol: "GOLD", weight: 0.4, anchor: 3656.2 },
      { symbol: "WTIOIL", weight: 0.3, anchor: 82.88 },
      { symbol: "SILVER", weight: 0.15, anchor: 43.772 },
      { symbol: "COPPER", weight: 0.15, anchor: 5.6305 },
    ],
  },
  {
    symbol: "CRYPTO4",
    name: "Crypto Majors Index",
    blurb: "Top L1 & Perp leaders (BTC 40% · ETH 25% · SOL 25% · HYPE 10%)",
    dp: 2,
    tick: 0.05,
    legs: [
      { symbol: "BTC", weight: 0.4, anchor: 58756.0 },
      { symbol: "ETH", weight: 0.25, anchor: 1628.1 },
      { symbol: "SOL", weight: 0.25, anchor: 69.95 },
      { symbol: "HYPE", weight: 0.1, anchor: 62.302 },
    ],
  },
] as const;

const BASKET_BY_SYM = new Map<string, BasketDef>(BASKETS.map((b) => [b.symbol.toUpperCase(), b]));

export function basketBySymbol(symbol: string | null | undefined): BasketDef | null {
  if (!symbol) return null;
  return BASKET_BY_SYM.get(symbol.trim().toUpperCase()) ?? null;
}

export function isBasketSymbol(symbol: string | null | undefined): boolean {
  return basketBySymbol(symbol) !== null;
}

/** Constant unit shares per leg so the index starts at 1,000.00 at anchor prices with zero drift. */
export function legShares(leg: BasketLegDef): number {
  return (BASKET_BASE_INDEX * leg.weight) / leg.anchor;
}

export function basketPriceFromMap(def: BasketDef, prices: ReadonlyMap<string, number | null | undefined>): number | null {
  let sum = 0;
  let weightCovered = 0;
  for (const leg of def.legs) {
    const p = prices.get(leg.symbol);
    if (p != null && Number.isFinite(p) && p > 0) {
      sum += legShares(leg) * p;
      weightCovered += leg.weight;
    }
  }
  if (weightCovered < 0.5) return null;
  return weightCovered < 0.999 ? sum / weightCovered : sum;
}

/** Composes a live MarketRow for a synthetic index/basket directly from its underlying live constituent MarketRows. */
export function composeBasketRow(def: BasketDef, bySymbol: ReadonlyMap<string, MarketRow>): (MarketRow & { assetId: number }) | null {
  const active: { leg: BasketLegDef; row: MarketRow }[] = [];
  for (const leg of def.legs) {
    const row = bySymbol.get(leg.symbol);
    if (row && (row.mark || row.mid)) active.push({ leg, row });
  }
  if (active.length < def.legs.length) return null;

  let mark = 0;
  let mid = 0;
  let oracle = 0;
  let prev = 0;
  let change = 0;
  let funding = 0;
  let hasChange = false;
  let hasFunding = false;
  let maxLeverage = Infinity;
  let isolatedOnly = false;
  let takerFee = 0;
  let makerFee = 0;
  let maintenanceBps = 0;
  let minVol = Infinity;
  let minOi = Infinity;

  for (const { leg, row } of active) {
    const sh = legShares(leg);
    const pMark = row.mark ?? row.mid ?? 0;
    const pMid = row.mid ?? row.mark ?? 0;
    const pOrc = row.oracle ?? pMark;
    const pPrev = row.prev ?? pMark;
    mark += sh * pMark;
    mid += sh * pMid;
    oracle += sh * pOrc;
    prev += sh * pPrev;
    if (row.change != null && Number.isFinite(row.change)) {
      change += leg.weight * row.change;
      hasChange = true;
    }
    if (row.funding != null && Number.isFinite(row.funding)) {
      funding += leg.weight * row.funding;
      hasFunding = true;
    }
    maxLeverage = Math.min(maxLeverage, row.maxLeverage || 1);
    if (row.isolatedOnly) isolatedOnly = true;
    takerFee += leg.weight * (row.takerFee || 0.0002);
    makerFee += leg.weight * (row.makerFee || 0);
    maintenanceBps = Math.max(maintenanceBps, row.maintenanceBps || 250);
    if (row.volume != null && row.volume > 0) minVol = Math.min(minVol, row.volume / leg.weight);
    if (row.openInterest != null && row.openInterest > 0 && pMark > 0) {
      minOi = Math.min(minOi, (row.openInterest * pMark) / leg.weight);
    }
  }

  const round = (v: number) => Math.round(v * 100) / 100;
  const finalMark = round(mark);
  const finalMid = round(mid);
  return {
    assetId: -1,
    symbol: def.symbol,
    name: def.name,
    logo: null,
    tags: ["featured", "basket", "index"],
    category: "Indices",
    postOnly: false,
    isolatedOnly,
    hours: "24/7",
    session: null,
    earnings: null,
    circulatingSupply: null,
    maxLeverage: Number.isFinite(maxLeverage) ? Math.max(1, Math.floor(maxLeverage)) : 10,
    baseLotsDecimals: 3,
    takerFee,
    makerFee,
    maintenanceBps,
    fundingInterval: 3600,
    fundingStart: 0,
    mark: finalMark,
    oracle: round(oracle),
    mid: finalMid,
    prev: round(prev),
    change: hasChange ? change : null,
    volume: Number.isFinite(minVol) ? Math.round(minVol) : null,
    openInterest: Number.isFinite(minOi) && finalMark > 0 ? minOi / finalMark : null,
    funding: hasFunding ? funding : null,
    dp: def.dp,
    tick: def.tick,
  };
}

export function composeAllBasketRows(bySymbol: ReadonlyMap<string, MarketRow>): (MarketRow & { assetId: number })[] {
  const out: (MarketRow & { assetId: number })[] = [];
  for (const def of BASKETS) {
    const row = composeBasketRow(def, bySymbol);
    if (row) out.push(row);
  }
  return out;
}

const BOOK_TIERS_USD = [500, 1_500, 3_500, 7_500, 15_000, 30_000, 60_000, 120_000, 250_000, 500_000] as const;

function sweepSideVwap(levels: readonly [number, number][], targetUsd: number): number | null {
  if (!levels.length || !(targetUsd > 0)) return null;
  let remUsd = targetUsd;
  let qtySum = 0;
  for (const [price, size] of levels) {
    if (!(price > 0) || !(size > 0)) continue;
    const levelUsd = price * size;
    if (levelUsd >= remUsd) {
      qtySum += remUsd / price;
      remUsd = 0;
      break;
    }
    qtySum += size;
    remUsd -= levelUsd;
  }
  if (remUsd > targetUsd * 0.02 || !(qtySum > 0)) return null;
  return targetUsd / qtySum;
}

/**
 * Composes a real executable composite L2 orderbook for a basket by sweeping each constituent's live L2 book
 * at cumulative USD notional tiers and converting marginal fills into index price/size levels.
 */
export function composeBasketBook(
  def: BasketDef,
  markets: ReadonlyMap<string, MarketRow>,
  books: ReadonlyMap<string, Book>,
): Book | null {
  const legBooks: { leg: BasketLegDef; book: Book }[] = [];
  for (const leg of def.legs) {
    const b = books.get(leg.symbol);
    const m = markets.get(leg.symbol);
    const ref = m?.mark ?? m?.mid ?? null;
    if (b && b.bids.length && b.asks.length) {
      legBooks.push({ leg, book: b });
    } else if (ref && ref > 0) {
      // Synthetic tight fallback level when a single constituent book is still hydrating
      const sp = ref * 0.0004;
      const sz = 250_000 / ref;
      legBooks.push({ leg, book: { bids: [[ref - sp, sz]], asks: [[ref + sp, sz]], mid: ref } });
    } else {
      return null;
    }
  }

  const buildSide = (side: "bids" | "asks"): [number, number][] => {
    const out: [number, number][] = [];
    let prevTierUsd = 0;
    let prevPrice = 0;
    for (const tierUsd of BOOK_TIERS_USD) {
      let idxPrice = 0;
      let ok = true;
      for (const { leg, book } of legBooks) {
        const vwap = sweepSideVwap(book[side], tierUsd * leg.weight);
        if (vwap == null) { ok = false; break; }
        idxPrice += legShares(leg) * vwap;
      }
      if (!ok || !(idxPrice > 0)) break;
      const deltaUsd = tierUsd - prevTierUsd;
      // Ensure strict monotonicity across composite tiers
      let snapped = Math.round(idxPrice / def.tick) * def.tick;
      if (prevPrice > 0) {
        if (side === "asks" && snapped <= prevPrice) snapped = +(prevPrice + def.tick).toFixed(def.dp);
        if (side === "bids" && snapped >= prevPrice) snapped = +(Math.max(def.tick, prevPrice - def.tick)).toFixed(def.dp);
      } else {
        snapped = +snapped.toFixed(def.dp);
      }
      const sizeUnits = +(deltaUsd / snapped).toFixed(3);
      if (sizeUnits > 0) {
        out.push([snapped, sizeUnits]);
        prevTierUsd = tierUsd;
        prevPrice = snapped;
      }
    }
    return out;
  };

  const bids = buildSide("bids");
  const asks = buildSide("asks");
  if (!bids.length || !asks.length) return null;
  const mid = +(((bids[0][0] + asks[0][0]) / 2)).toFixed(def.dp);
  return { bids, asks, mid };
}

/** Composes aligned historical OHLCV bars for a basket from constituent OHLCV series using forward-fill for quiet bars. */
export function composeBasketCandles(def: BasketDef, seriesBySymbol: ReadonlyMap<string, readonly Bar[]>): Bar[] {
  const timeSet = new Set<number>();
  const maps = new Map<string, Map<number, Bar>>();
  for (const leg of def.legs) {
    const arr = seriesBySymbol.get(leg.symbol) || [];
    const byT = new Map<number, Bar>();
    for (const b of arr) {
      if (b && Number.isFinite(b.time) && b.close > 0) {
        byT.set(b.time, b);
        timeSet.add(b.time);
      }
    }
    if (!byT.size) return [];
    maps.set(leg.symbol, byT);
  }
  const times = [...timeSet].sort((a, b) => a - b);
  const lastKnown = new Map<string, Bar>();
  const out: Bar[] = [];
  for (const t of times) {
    let allReady = true;
    for (const leg of def.legs) {
      const b = maps.get(leg.symbol)!.get(t);
      if (b) lastKnown.set(leg.symbol, b);
      else if (!lastKnown.has(leg.symbol)) allReady = false;
    }
    if (!allReady) continue;
    let o = 0, h = 0, l = 0, c = 0, vol = 0;
    for (const leg of def.legs) {
      const sh = legShares(leg);
      const exact = maps.get(leg.symbol)!.get(t);
      const prev = lastKnown.get(leg.symbol)!;
      if (exact) {
        o += sh * exact.open;
        h += sh * exact.high;
        l += sh * exact.low;
        c += sh * exact.close;
        vol += exact.volume || 0;
      } else {
        o += sh * prev.close;
        h += sh * prev.close;
        l += sh * prev.close;
        c += sh * prev.close;
      }
    }
    const open = +o.toFixed(def.dp);
    const close = +c.toFixed(def.dp);
    const high = +Math.max(open, close, h).toFixed(def.dp);
    const low = +Math.min(open, close, l).toFixed(def.dp);
    out.push({
      time: t,
      open,
      high,
      low,
      close,
      volume: Math.round(vol),
      baseVolume: close > 0 ? +(vol / close).toFixed(3) : 0,
      count: 1,
    });
  }
  return out;
}

export interface BasketPosition {
  key: string;
  def: BasketDef;
  side: "long" | "short";
  totalSizeUsd: number;
  totalMarginUsd: number;
  totalPnlUsd: number;
  roePct: number | null;
  effectiveLeverage: number | null;
  indexMark: number | null;
  legs: Pos[];
}

/**
 * Detects complete basket positions held across a trader's open Phoenix positions (all constituent legs open
 * in the same direction) so the ledger can present a single CEX basket row with 1-click 50% / 100% atomic close.
 */
export function detectBasketPositions(
  positions: readonly Pos[],
  markets: readonly MarketRow[],
): { baskets: BasketPosition[]; claimedKeys: Set<string> } {
  const bySymSide = new Map<string, Pos>();
  for (const p of positions) {
    const k = p.symbol.toUpperCase() + ":" + p.side;
    if (!bySymSide.has(k)) bySymSide.set(k, p);
  }
  const marketMap = new Map(markets.map((m) => [m.symbol.toUpperCase(), m]));
  const baskets: BasketPosition[] = [];
  const claimedKeys = new Set<string>();

  for (const def of BASKETS) {
    for (const side of ["long", "short"] as const) {
      const legs: Pos[] = [];
      let complete = true;
      for (const leg of def.legs) {
        const k = leg.symbol.toUpperCase() + ":" + side;
        const p = bySymSide.get(k);
        if (!p || claimedKeys.has(p.symbol + ":" + p.sub)) {
          complete = false;
          break;
        }
        legs.push(p);
      }
      if (!complete) continue;
      let totalSizeUsd = 0;
      let totalMarginUsd = 0;
      let totalPnlUsd = 0;
      for (const p of legs) {
        const notional = p.value ?? Math.abs(p.size) * (p.mark ?? p.entry ?? 0);
        totalSizeUsd += notional;
        totalMarginUsd += p.held ?? p.margin ?? (p.lev && p.lev > 0 ? notional / p.lev : 0);
        totalPnlUsd += p.pnl ?? 0;
        claimedKeys.add(p.symbol + ":" + p.sub);
      }
      const idxRow = marketMap.get(def.symbol);
      baskets.push({
        key: `${def.symbol}:${side}`,
        def,
        side,
        totalSizeUsd,
        totalMarginUsd,
        totalPnlUsd,
        roePct: totalMarginUsd > 0 ? (totalPnlUsd / totalMarginUsd) * 100 : null,
        effectiveLeverage: totalMarginUsd > 0 ? totalSizeUsd / totalMarginUsd : null,
        indexMark: idxRow?.mark ?? idxRow?.mid ?? null,
        legs,
      });
    }
  }
  return { baskets, claimedKeys };
}
