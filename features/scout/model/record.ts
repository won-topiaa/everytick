/**
 * A trader's own record, read from their fills. Pure: the fills come from the venue by wallet address (public
 * chain data; nothing is imported or typed in), and everything Scout says about "how you trade" is counted here.
 *
 *   fills → trips (a position from flat to flat, per market and subaccount) → cuts (how a kind of trip went)
 *
 * Two rules hold everywhere: a figure is never given without the number of trips behind it, and under ENOUGH
 * trips a cut says so instead of a rate. Nothing here advises; it counts.
 */
export interface RawFill { time: number; market: string; sub: number; price: number; before: number; after: number; pnl: number; fee: number; maker: boolean; type: string }
export interface Trip {
  market: string; side: "long" | "short"; sub: number;
  open: number; close: number | null;         // seconds; null while the position is still open
  entry: number; exit: number | null;         // size-weighted prices
  size: number; notional: number;             // the most it held, and that at the entry price
  pnl: number; fees: number; fills: number;   // pnl is after fees
  closedBy: "stop" | "liquidation" | "take profit" | "order";
  afterLossSec: number | null;                // seconds since the trader's previous trip closed at a loss; null when it closed at a gain or there is none
}
export const ENOUGH = 20;       // trips before a rate means anything
export const LINE_MIN = 6;      // trips of one kind before the ticket says a line about them
export const SOON_SEC = 600;    // "right after a loss": within ten minutes

const exitOf = (type: string): Trip["closedBy"] => /liquid/i.test(type) ? "liquidation" : /stop/i.test(type) ? "stop" : /take|profit|tp/i.test(type) ? "take profit" : "order";

/** Fills (any order) → trips, oldest first. A fill that takes a position through zero closes one trip and opens the next. */
export function tripsOf(fills: RawFill[]): Trip[] {
  const by = new Map<string, RawFill[]>();
  for (const f of fills) { if (!f.market || !Number.isFinite(f.price) || !Number.isFinite(f.before) || !Number.isFinite(f.after)) continue; const k = f.sub + ":" + f.market; (by.get(k) || by.set(k, []).get(k)!).push(f); }
  const out: Trip[] = [];
  for (const rows of by.values()) {
    rows.sort((a, b) => a.time - b.time);
    let t: (Trip & { inQty: number; outQty: number; outSum: number }) | null = null;
    const start = (f: RawFill, qty: number, side: "long" | "short"): typeof t => ({ market: f.market, side, sub: f.sub, open: f.time, close: null, entry: f.price, exit: null, size: Math.abs(qty), notional: 0, pnl: 0, fees: 0, fills: 0, closedBy: "order", afterLossSec: null, inQty: Math.abs(qty), outQty: 0, outSum: 0 });
    const end = (f: RawFill) => { if (!t) return; t.close = f.time; t.exit = t.outQty > 0 ? t.outSum / t.outQty : f.price; t.closedBy = exitOf(f.type); t.notional = t.size * t.entry; const { inQty: _i, outQty: _o, outSum: _s, ...trip } = t; void _i; void _o; void _s; out.push(trip); t = null; };
    for (const f of rows) {
      const flat = (x: number) => Math.abs(x) < 1e-12, d = f.after - f.before;
      if (flat(d)) continue;
      const flips = !flat(f.before) && !flat(f.after) && Math.sign(f.before) !== Math.sign(f.after);
      // the first fill we have of a position: from flat, or (history that starts mid-position) from what was already held
      if (!t) { const held = flat(f.before) ? d : f.before; t = start(f, held, held > 0 ? "long" : "short")!; t.inQty = flat(f.before) ? 0 : Math.abs(f.before); t.size = Math.abs(f.before); }
      t.fills++; t.pnl += (f.pnl || 0) - (f.fee || 0); t.fees += f.fee || 0;
      const adds = Math.abs(f.after) > Math.abs(f.before) && !flips;
      if (adds) { const q = Math.abs(d); t.entry = t.inQty + q > 0 ? (t.entry * t.inQty + f.price * q) / (t.inQty + q) : f.price; t.inQty += q; t.size = Math.max(t.size, Math.abs(f.after)); }
      else { const q = flips ? Math.abs(f.before) : Math.abs(d); t.outQty += q; t.outSum += f.price * q; }
      if (flat(f.after)) end(f);
      else if (flips) { end(f); t = start(f, f.after, f.after > 0 ? "long" : "short")!; t.fills = 1; }
    }
    if (t) { t.notional = t.size * t.entry; const { inQty: _i, outQty: _o, outSum: _s, ...trip } = t; void _i; void _o; void _s; out.push(trip); }
  }
  out.sort((a, b) => a.open - b.open);
  // what the trader did right after a loss: the gap from the last losing close to this open
  let lastLoss: number | null = null;
  const closes = out.filter((x) => x.close != null).sort((a, b) => a.close! - b.close!);
  let i = 0;
  for (const trip of out) {
    while (i < closes.length && closes[i].close! <= trip.open) { lastLoss = closes[i].pnl < 0 ? closes[i].close! : null; i++; }
    trip.afterLossSec = lastLoss != null && closes.slice(0, i).at(-1) !== trip ? trip.open - lastLoss : null;
  }
  return out;
}

export interface Cut { key: string; n: number; wins: number; pnl: number; avgWin: number; avgLoss: number; holdSec: number }
/** How a set of closed trips went. */
export function cut(key: string, trips: Trip[]): Cut {
  const done = trips.filter((t) => t.close != null), wins = done.filter((t) => t.pnl > 0), losses = done.filter((t) => t.pnl < 0);
  const sum = (a: Trip[]) => a.reduce((s, t) => s + t.pnl, 0), holds = done.map((t) => t.close! - t.open).sort((a, b) => a - b);
  return { key, n: done.length, wins: wins.length, pnl: sum(done), avgWin: wins.length ? sum(wins) / wins.length : 0, avgLoss: losses.length ? sum(losses) / losses.length : 0, holdSec: holds.length ? holds[holds.length >> 1] : 0 };
}
const groupBy = (trips: Trip[], keyOf: (t: Trip) => string | null): Cut[] => {
  const m = new Map<string, Trip[]>();
  for (const t of trips) { const k = keyOf(t); if (k == null) continue; (m.get(k) || m.set(k, []).get(k)!).push(t); }
  return [...m].map(([k, v]) => cut(k, v)).filter((c) => c.n > 0).sort((a, b) => b.n - a.n);
};
export const HOLD_BANDS: [string, number][] = [["under 5 min", 300], ["5 to 60 min", 3600], ["1 to 24 hours", 86400], ["over a day", Infinity]];
export const holdBand = (sec: number) => HOLD_BANDS.find(([, max]) => sec < max)![0];
export const hourBand = (sec: number, tzMin: number) => { const h = ((Math.floor((sec + tzMin * 60) / 3600) % 24) + 24) % 24; return h < 6 ? "00 to 06" : h < 12 ? "06 to 12" : h < 18 ? "12 to 18" : "18 to 24"; };
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };

export interface TradeRecord {
  trips: number; open: number; since: number | null; until: number | null; enough: boolean;
  total: Cut; fees: number;
  byMarket: Cut[]; bySide: Cut[]; byHour: Cut[]; byHold: Cut[]; byExit: Cut[];
  afterLoss: { soon: Cut; rest: Cut };     // opened within ten minutes of a losing close, against every other trip
  bySize: { big: Cut; usual: Cut };        // at least twice the trader's median size, against the rest
}
/** The record: every cut of the closed trips. `tzMin` is the trader's offset from UTC in minutes (hours are theirs). */
export function recordOf(trips: Trip[], tzMin = 0): TradeRecord {
  const done = trips.filter((t) => t.close != null), mid = median(done.map((t) => t.notional));
  return {
    trips: done.length, open: trips.length - done.length, since: done.length ? done[0].open : null, until: done.length ? Math.max(...done.map((t) => t.close!)) : null, enough: done.length >= ENOUGH,
    total: cut("all", done), fees: done.reduce((s, t) => s + t.fees, 0),
    byMarket: groupBy(done, (t) => t.market), bySide: groupBy(done, (t) => t.side), byHour: groupBy(done, (t) => hourBand(t.open, tzMin)),
    byHold: groupBy(done, (t) => holdBand(t.close! - t.open)), byExit: groupBy(done, (t) => t.closedBy),
    afterLoss: { soon: cut("within 10 min of a loss", done.filter((t) => t.afterLossSec != null && t.afterLossSec <= SOON_SEC)), rest: cut("the rest", done.filter((t) => !(t.afterLossSec != null && t.afterLossSec <= SOON_SEC))) },
    bySize: { big: cut("twice your usual size or more", done.filter((t) => mid > 0 && t.notional >= 2 * mid)), usual: cut("your usual size", done.filter((t) => !(mid > 0 && t.notional >= 2 * mid))) },
  };
}

const money = (v: number) => (v < 0 ? "−$" : "$") + (Math.abs(v) >= 100 ? Math.round(Math.abs(v)).toLocaleString("en-US") : Math.abs(v).toFixed(2));
/** A cut in words: counts first, then what it made. "14 trades: 4 won, average win $52, average loss −$38, −$172 in all" */
export function cutWords(c: Cut): string {
  if (!c.n) return "no closed trades";
  return c.n + (c.n === 1 ? " trade: " : " trades: ") + c.wins + " won" + (c.wins ? ", average win " + money(c.avgWin) : "") + (c.n - c.wins > 0 && c.avgLoss ? ", average loss " + money(c.avgLoss) : "") + ", " + money(c.pnl) + " in all";
}

/**
 * The line the ticket says before a signature, for the order about to be placed: the most specific kind of trip the
 * trader has enough of (this market and side, then this market, then right-after-a-loss). Facts and counts; null
 * when there are too few to say anything.
 */
export function lineFor(trips: Trip[], q: { market: string; side: "long" | "short"; now: number }): string | null {
  const done = trips.filter((t) => t.close != null);
  const lastLoss = [...done].sort((a, b) => b.close! - a.close!)[0];
  if (lastLoss && lastLoss.pnl < 0 && q.now - lastLoss.close! <= SOON_SEC && q.now >= lastLoss.close!) {
    const soon = cut("", done.filter((t) => t.afterLossSec != null && t.afterLossSec <= SOON_SEC));
    if (soon.n >= LINE_MIN) return "Your last trade closed at a loss " + Math.max(1, Math.round((q.now - lastLoss.close!) / 60)) + " min ago. Trades you opened within 10 min of a loss: " + cutWords(soon) + ".";
  }
  const same = cut("", done.filter((t) => t.market === q.market && t.side === q.side));
  if (same.n >= LINE_MIN) return "Your " + q.market + " " + q.side + "s: " + cutWords(same) + ".";
  const market = cut("", done.filter((t) => t.market === q.market));
  if (market.n >= LINE_MIN) return "Your " + q.market + " trades: " + cutWords(market) + ".";
  return null;
}

/** What the record suggests for the board: the markets the trader really trades that no group is on, and the bar that fits how long they hold. */
export type RecordIdea = { do: "group"; symbol: string; times: number; why: string } | { do: "frame"; sec: number; why: string };
export function ideasFrom(trips: Trip[], board: { markets: string[]; frameSec: number | null }, now: number, known: (symbol: string) => boolean = () => true): RecordIdea[] {
  const recent = trips.filter((t) => t.close != null && now - t.open <= 30 * 86400), out: RecordIdea[] = [];
  for (const c of groupBy(recent, (t) => t.market)) {
    if (out.length >= 2) break;
    if (c.n >= 5 && known(c.key) && !board.markets.includes(c.key)) out.push({ do: "group", symbol: c.key, times: c.n, why: "You closed " + c.n + " " + c.key + " trades in the last 30 days, and no group of this board is on it." });
  }
  const all = cut("", recent);
  if (all.n >= 10) {
    // a bar a trade spans about thirty of: a 10-minute hold reads on 15-second or 1-minute bars, a day's hold on 1-hour bars
    const fit = [60, 300, 900, 3600, 14400, 86400].find((sec) => all.holdSec / sec <= 60) ?? 86400;
    if (board.frameSec != null && fit !== board.frameSec && (fit >= board.frameSec * 4 || fit * 4 <= board.frameSec)) out.push({ do: "frame", sec: fit, why: "Half your trades in the last 30 days were held under " + holdWords(all.holdSec) + ", and this chart is on " + barWords(board.frameSec) + " bars." });
  }
  return out;
}
export const barWords = (sec: number) => (sec < 60 ? sec + "-second" : sec < 3600 ? sec / 60 + "-minute" : sec < 86400 ? sec / 3600 + "-hour" : "daily");
export const holdWords = (sec: number) => (sec < 90 ? Math.max(1, Math.round(sec)) + " seconds" : sec < 5400 ? Math.round(sec / 60) + " minutes" : sec < 129600 ? Math.round(sec / 3600) + " hours" : Math.round(sec / 86400) + " days");

/**
 * An idea tested on the trader's own trades: every trip replayed against the bars between its open and its close
 * with a stop `stopPct` percent from the entry. A trip whose bars are missing is left out and counted, not guessed.
 * Within a bar the stop is assumed to fill at its price (no slippage): the real result would be a little worse.
 */
export interface Bar4 { t: number; h: number; l: number }
export interface WhatIf { stopPct: number; tested: number; skipped: number; stopped: number; actual: number; withRule: number; wouldHaveWon: number }
export function whatIfStop(trips: Trip[], barsOf: (trip: Trip) => Bar4[] | null, stopPct: number): WhatIf {
  const out: WhatIf = { stopPct, tested: 0, skipped: 0, stopped: 0, actual: 0, withRule: 0, wouldHaveWon: 0 };
  for (const t of trips) {
    if (t.close == null || !(t.entry > 0) || !(t.notional > 0)) continue;
    const bars = barsOf(t);
    if (!bars || !bars.length || bars[0].t > t.open + 2 * (bars[1] ? bars[1].t - bars[0].t : 3600)) { out.skipped++; continue; }
    const stop = t.side === "long" ? t.entry * (1 - stopPct / 100) : t.entry * (1 + stopPct / 100);
    const hit = bars.some((b) => b.t <= t.close! && (t.side === "long" ? b.l <= stop : b.h >= stop));
    out.tested++; out.actual += t.pnl;
    if (hit) { out.stopped++; out.withRule += -(stopPct / 100) * t.notional - t.fees; if (t.pnl > 0) out.wouldHaveWon++; }
    else out.withRule += t.pnl;
  }
  return out;
}
export function whatIfWords(w: WhatIf): string {
  if (!w.tested && !w.skipped) return "There is no closed trade to replay yet: the test needs at least one position opened and closed.";
  if (!w.tested) return "None of your closed trades can be replayed yet: our bars do not reach back to them.";
  return "With a " + w.stopPct + "% stop on each of " + w.tested + " trades: " + w.stopped + " would have been stopped (" + w.wouldHaveWon + " of those ended as wins without it). Result " + money(w.withRule) + " against " + money(w.actual) + " as traded." + (w.skipped ? " " + w.skipped + " older trades were left out: no bars for them." : "") + " Stops are assumed to fill at their price.";
}

/** The last seven days against the trader's own record before them: for the week's review. */
export function weekOf(trips: Trip[], now: number): { week: Cut; before: Cut; worstMarket: Cut | null; bestMarket: Cut | null; soon: Cut } {
  const done = trips.filter((t) => t.close != null), from = now - 7 * 86400, week = done.filter((t) => t.close! >= from), markets = groupBy(week, (t) => t.market).filter((c) => c.n >= 2).sort((a, b) => b.pnl - a.pnl);
  return { week: cut("this week", week), before: cut("before", done.filter((t) => t.close! < from)), bestMarket: markets[0] && markets[0].pnl > 0 ? markets[0] : null, worstMarket: markets.length && markets[markets.length - 1].pnl < 0 ? markets[markets.length - 1] : null, soon: cut("", week.filter((t) => t.afterLossSec != null && t.afterLossSec <= SOON_SEC)) };
}
/** The week in three plain sentences, from the counts alone (what Scout is given, and what is said if the model is away). */
export function weekWords(trips: Trip[], now: number): string[] {
  const w = weekOf(trips, now);
  if (!w.week.n) return ["No trade closed in the last seven days."];
  const out = ["This week: " + cutWords(w.week) + "."];
  if (w.bestMarket || w.worstMarket) out.push([w.bestMarket ? "Best market: " + w.bestMarket.key + " (" + cutWords(w.bestMarket) + ")" : "", w.worstMarket ? "worst: " + w.worstMarket.key + " (" + cutWords(w.worstMarket) + ")" : ""].filter(Boolean).join("; ") + ".");
  if (w.soon.n >= 2) out.push("Opened within 10 min of a loss: " + cutWords(w.soon) + ".");
  else if (w.before.n >= ENOUGH) out.push("Before this week: " + cutWords(w.before) + ".");
  return out;
}
