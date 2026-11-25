/**
 * Points are the basis of the token allocation, so every rule here is deterministic and replayable from
 * venue fills (and, for quoting, from the maker engine's samples). Credits are keyed by fill or sample id;
 * a credit may change until its week is final, and never after.
 */

export interface Tier { upToUsd: number | null; mult: number }

export interface QuoteWeights {
  /** points per USD of the smaller side, per minute both sides are quoted */
  pointsPerUsdMinute: number;
  /** quotes at or inside this distance from mark earn the full rate */
  fullSpreadBps: number;
  /** quotes beyond this distance earn nothing */
  maxSpreadBps: number;
  minUsdPerSide: number;
  /** size above this does not earn more */
  maxUsdPerSide: number;
  dailyCapPoints: number;
}

export interface Weights {
  makerPointsPerUsd: number;
  takerPointsPerUsd: number;
  holdPointsPerUsdHour: number;
  minHoldUsd: number;
  /** legacy flat cap, used only when no tiers are configured */
  dailyVolumeCapUsd: number;
  /** marginal multipliers on each wallet's cumulative daily volume (maker and taker together) */
  volumeTiers?: Tier[];
  holdDailyCapPoints: number;
  roundTripWindowSec: number;
  /**
   * Maker-against-maker round trips inside the window are spread capture, but one taker hitting both sides
   * can manufacture them. When true they count at `makerRoundTripMult` (default 0.25), on at most
   * `makerRoundTripDailyUsd` (default 25,000) of such volume a day; when false they net out like any other.
   */
  makerRoundTrips?: boolean;
  makerRoundTripMult?: number;
  makerRoundTripDailyUsd?: number;
  quote?: QuoteWeights;
  referrerShareBps: number;
  refereeBoostBps: number;
  refereeBoostEpochs: number;
}

export interface Fill {
  id: string;
  time: number;
  market: string;
  price: number;
  baseDelta: number;
  baseAfter: number;
  liquidity: "maker" | "taker";
  tradeType: string;
  signature: string;
  /** venue subaccount; positions and round trips are tracked per subaccount */
  subaccount?: number;
}

export interface QuoteSample {
  /** epoch seconds, one per market per minute */
  time: number;
  market: string;
  mark: number;
  bidPx: number | null;
  askPx: number | null;
  bidUsd: number;
  askUsd: number;
}

export interface Credit {
  id: string;
  kind: "trade" | "hold" | "quote";
  time: number;
  market: string;
  points: number;
  usd: number;
}

export function weekEpoch(sec: number) {
  const date = new Date(sec * 1000);
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return utc.getUTCFullYear() + "-W" + String(week).padStart(2, "0");
}

export function epochStart(epoch: string) {
  const [yearText, weekText] = epoch.split("-W");
  const year = Number(yearText);
  const week = Number(weekText);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const day = jan4.getUTCDay() || 7;
  const monday = new Date(jan4);
  monday.setUTCDate(jan4.getUTCDate() - day + 1 + (week - 1) * 7);
  return Math.floor(monday.getTime() / 1000);
}

/** A week is final two days after it ends; credits in final weeks never change. */
export const GRACE_SEC = 2 * 24 * 3600;
export function isFinal(epoch: string, now: number) {
  return now >= epochStart(epoch) + 7 * 24 * 3600 + GRACE_SEC;
}

function dayKey(sec: number) {
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

function tiersOf(w: Weights): Tier[] {
  if (w.volumeTiers?.length) return w.volumeTiers;
  return [{ upToUsd: w.dailyVolumeCapUsd, mult: 1 }, { upToUsd: null, mult: 0 }];
}

/** Points for `usd` of volume when `before` USD already traded today, walking the tiers. */
export function tieredUsd(before: number, usd: number, tiers: Tier[]): number {
  let left = usd;
  let at = before;
  let out = 0;
  let floor = 0;
  for (const tier of tiers) {
    const top = tier.upToUsd == null ? Infinity : tier.upToUsd;
    if (at < top && left > 0) {
      const room = top - Math.max(at, floor);
      const take = Math.min(left, room);
      out += take * tier.mult;
      left -= take;
      at += take;
    }
    floor = top;
    if (left <= 0) break;
  }
  return out;
}

/**
 * Trade and hold credits for one wallet.
 * - Only limit and market fills count; liquidations and ADL never do.
 * - Both sides of a self-trade inside one transaction are dropped.
 * - An opposite fill within the round-trip window cancels the earlier one, unless both are maker fills
 *   (quoting both sides is what a market maker does).
 * - Volume earns along daily tiers, in time order, so an earlier credit never depends on later volume.
 * Fills in `washed` (cross-wallet matches found by the ledger) are dropped before anything else.
 */
export function scoreFills(fills: Fill[], weights: Weights, now: number, washed: Set<string> = new Set()): Credit[] {
  const organic = fills.filter((f) => (f.tradeType === "limit" || f.tradeType === "market") && f.price > 0 && f.baseDelta !== 0 && f.id && !washed.has(f.id));
  const bySig = new Map<string, Fill[]>();
  for (const fill of organic) {
    const group = bySig.get(fill.signature) || [];
    group.push(fill);
    bySig.set(fill.signature, group);
  }
  const selfTrade = new Set<string>();
  for (const group of bySig.values()) {
    if (group.some((f) => f.baseDelta > 0) && group.some((f) => f.baseDelta < 0)) group.forEach((f) => selfTrade.add(f.id));
  }
  const rest = organic.filter((f) => !selfTrade.has(f.id)).sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
  // `open` is what can still be netted by a later opposite fill; `rt` is volume already matched maker-to-maker
  type Lot = { time: number; side: 1 | -1; base: number; open: number; rt: number; price: number; liquidity: "maker" | "taker"; id: string; market: string };
  const books = new Map<string, Lot[]>();
  const kept: Lot[] = [];
  const makerOk = weights.makerRoundTrips !== false;
  for (const fill of rest) {
    const side: 1 | -1 = fill.baseDelta > 0 ? 1 : -1;
    const liquidity = fill.liquidity === "maker" ? "maker" : "taker";
    let base = Math.abs(fill.baseDelta);
    let rt = 0;
    const key = fill.market + "#" + (fill.subaccount ?? 0);
    const book = books.get(key) || [];
    for (const lot of book) {
      if (base <= 1e-12) break;
      if (lot.side === side || fill.time - lot.time > weights.roundTripWindowSec || lot.open <= 1e-12) continue;
      const take = Math.min(base, lot.open);
      lot.open -= take;
      base -= take;
      if (makerOk && lot.liquidity === "maker" && liquidity === "maker") {
        lot.rt += take; // both legs stay, discounted
        rt += take;
      } else {
        lot.base -= take; // a taker leg: both sides net out
      }
    }
    const live = book.filter((lot) => lot.open > 1e-12 && fill.time - lot.time <= weights.roundTripWindowSec);
    books.set(key, live);
    const lot: Lot = { time: fill.time, side, base: base + rt, open: base, rt, price: fill.price, liquidity, id: fill.id, market: fill.market };
    if (lot.base > 1e-9) {
      if (base > 1e-9) live.push(lot);
      kept.push(lot);
    }
  }
  const tiers = tiersOf(weights);
  const rtMult = weights.makerRoundTripMult ?? 0.25;
  const rtCap = weights.makerRoundTripDailyUsd ?? 25_000;
  const dayUsd = new Map<string, number>();
  const dayRt = new Map<string, number>();
  const trades: Credit[] = [];
  for (const lot of kept.filter((l) => l.base > 1e-12).sort((a, b) => a.time - b.time || a.id.localeCompare(b.id))) {
    const key = dayKey(lot.time);
    const rtUsdRaw = Math.min(lot.rt, lot.base) * lot.price;
    const rtBefore = dayRt.get(key) || 0;
    const rtUsd = Math.max(0, Math.min(rtUsdRaw, rtCap - rtBefore));
    dayRt.set(key, rtBefore + rtUsdRaw);
    const usd = (lot.base * lot.price - rtUsdRaw) + rtUsd * rtMult;
    const before = dayUsd.get(key) || 0;
    dayUsd.set(key, before + usd);
    const counted = tieredUsd(before, usd, tiers);
    const rate = lot.liquidity === "maker" ? weights.makerPointsPerUsd : weights.takerPointsPerUsd;
    trades.push({ id: "trade:" + lot.id, kind: "trade", time: lot.time, market: lot.market, usd: counted, points: counted * rate });
  }
  return [...trades, ...scoreHolds(rest, weights, now)];
}

function scoreHolds(fills: Fill[], weights: Weights, now: number): Credit[] {
  const byMarket = new Map<string, Fill[]>();
  for (const fill of fills) {
    const k = fill.market + "#" + (fill.subaccount ?? 0);
    const list = byMarket.get(k) || [];
    list.push(fill);
    byMarket.set(k, list);
  }
  const raw: Credit[] = [];
  for (const [, list] of byMarket) {
    const market = list[0].market;
    const sub = list[0].subaccount ?? 0;
    const tag = sub ? market + "/" + sub : market;
    list.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
    let open: { time: number; notional: number } | null = null;
    const close = (until: number) => {
      if (!open || open.notional < weights.minHoldUsd || until <= open.time) return;
      // split at UTC midnight so each day's cap sees only that day's hours
      let start = open.time;
      while (start < until) {
        const midnight = (Math.floor(start / 86400) + 1) * 86400;
        const end = Math.min(until, midnight);
        raw.push({ id: "hold:" + tag + ":" + open.time + (start === open.time ? "" : ":" + start), kind: "hold", time: start, market, usd: open.notional, points: open.notional * ((end - start) / 3600) * weights.holdPointsPerUsdHour });
        start = end;
      }
    };
    for (const fill of list) {
      close(fill.time);
      const notional = Math.abs(fill.baseAfter) * fill.price;
      open = notional > 0 ? { time: fill.time, notional } : null;
    }
    if (open) close(now);
  }
  return capDaily(raw, weights.holdDailyCapPoints);
}

/** Cap points per UTC day in time order: the earliest credits fill the cap first. */
function capDaily(rows: Credit[], cap: number): Credit[] {
  const used = new Map<string, number>();
  return [...rows].sort((a, b) => a.time - b.time || a.id.localeCompare(b.id)).map((row) => {
    const key = dayKey(row.time);
    const before = used.get(key) || 0;
    const points = Math.max(0, Math.min(row.points, cap - before));
    used.set(key, before + points);
    return { ...row, points };
  });
}

/** Distance of a quote from mark in basis points (on the passive side), or null when it crosses. */
function bpsFrom(mark: number, px: number | null, side: "bid" | "ask") {
  if (px == null || !(px > 0) || !(mark > 0)) return null;
  const d = side === "bid" ? (mark - px) / mark : (px - mark) / mark;
  return d < 0 ? null : d * 10_000;
}

/**
 * Quote credits: both sides resting near mark, each sample worth one minute.
 * Earned on the smaller side's size, scaled down linearly from full rate at `fullSpreadBps` to zero at
 * `maxSpreadBps`, capped per day in time order. Samples come from the maker engine, one per market per minute.
 */
export function scoreQuotes(samples: QuoteSample[], weights: Weights): Credit[] {
  const q = weights.quote;
  if (!q) return [];
  const seen = new Set<string>();
  const rows: Credit[] = [];
  for (const s of [...samples].sort((a, b) => a.time - b.time || a.market.localeCompare(b.market))) {
    const minute = Math.floor(s.time / 60) * 60;
    const id = "quote:" + s.market + ":" + minute;
    if (seen.has(id)) continue;
    seen.add(id);
    const db = bpsFrom(s.mark, s.bidPx, "bid");
    const da = bpsFrom(s.mark, s.askPx, "ask");
    if (db == null || da == null) continue;
    const size = Math.min(s.bidUsd, s.askUsd, q.maxUsdPerSide);
    if (!(size >= q.minUsdPerSide)) continue;
    const worst = Math.max(db, da);
    if (worst > q.maxSpreadBps) continue;
    const tight = worst <= q.fullSpreadBps ? 1 : (q.maxSpreadBps - worst) / (q.maxSpreadBps - q.fullSpreadBps);
    rows.push({ id, kind: "quote", time: minute, market: s.market, usd: size, points: size * q.pointsPerUsdMinute * tight });
  }
  return capDaily(rows, q.dailyCapPoints);
}

/**
 * Fills that two registered wallets traded with each other: same transaction, same market, same price,
 * opposite size. Both sides are dropped. `others` holds the other wallets' fills in the same signatures.
 */
export function crossWalletWash(mine: Fill[], others: { pubkey: string; fill: Fill }[]): { mine: Set<string>; theirs: { pubkey: string; id: string }[] } {
  const bySig = new Map<string, { pubkey: string; fill: Fill }[]>();
  for (const o of others) {
    const list = bySig.get(o.fill.signature) || [];
    list.push(o);
    bySig.set(o.fill.signature, list);
  }
  const out = { mine: new Set<string>(), theirs: [] as { pubkey: string; id: string }[] };
  for (const f of mine) {
    const peers = bySig.get(f.signature);
    if (!peers) continue;
    for (const p of peers) {
      const g = p.fill;
      if (g.market !== f.market || Math.abs(g.price - f.price) > 1e-9 * Math.max(1, f.price)) continue;
      if (Math.sign(g.baseDelta) === Math.sign(f.baseDelta)) continue;
      if (Math.abs(Math.abs(g.baseDelta) - Math.abs(f.baseDelta)) > 1e-9 * Math.max(1, Math.abs(f.baseDelta))) continue;
      out.mine.add(f.id);
      out.theirs.push({ pubkey: p.pubkey, id: g.id });
    }
  }
  return out;
}

export function applyBoost(points: number, joinedAt: number, at: number, weights: Weights) {
  const weeks = Math.floor(Math.max(0, at - joinedAt) / (7 * 24 * 3600));
  if (weeks >= weights.refereeBoostEpochs) return points;
  return points * (1 + weights.refereeBoostBps / 10000);
}

export function referrerShare(points: number, weights: Weights) {
  return points * weights.referrerShareBps / 10000;
}
