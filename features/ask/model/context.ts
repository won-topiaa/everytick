/**
 * Ask: the rest of the DATA a question may use, all computed here from what the server fetched itself.
 * - A tokenized stock against its share: the token's gap to the share over the chart period, and how far the token
 *   moved while the US market was shut against the share's gap at the next regular open.
 * - The asker's own: their trades in this token (the recent tape, the same prints the chart marks), the balance on
 *   chain, and the lines they drew (sent by their browser, checked here, and labelled as theirs).
 * - Similar past patterns: the chart's similarity search, as past statistics with their sample size.
 * A figure the data cannot support is written as not available, never estimated.
 */
import { gapPct, usSession } from "./stock.ts";
import { intervalName, type Bar } from "./facts.ts";

const NA = "not available";
const fix = (n: number, d = 2) => n.toFixed(d);
const signed = (n: number) => (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
const price = (n: number) => (Math.abs(n) >= 1 ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : n.toPrecision(4));
type When = (t: number) => string;

// ---- 3. the token against the share ---------------------------------------------------------------------------

/** the share-candle interval the gap is read at: the chart's own when the share has it, else the nearest */
export function premiumInterval(interval: number): number {
  return interval <= 60 ? 60 : interval <= 300 ? 300 : interval <= 900 ? 900 : 3600;
}

export interface PremiumStats { n: number; current: number; currentAt: number; mean: number; max: number; maxAt: number; min: number; minAt: number; from: number; to: number }

/** the token's gap to the share on the candles both have (the same start time), from `from` to `to` */
export function premiumStats(token: Bar[], share: Bar[], from: number, to: number): PremiumStats | null {
  const s = new Map(share.map((b) => [b.t, b.c]));
  const g: { t: number; p: number }[] = [];
  for (const b of token) {
    if (b.t < from || b.t > to) continue;
    const c = s.get(b.t);
    if (c && c > 0 && b.c > 0) g.push({ t: b.t, p: gapPct(b.c, c) });
  }
  if (g.length < 2) return null;
  let max = g[0], min = g[0], sum = 0;
  for (const x of g) { sum += x.p; if (x.p > max.p) max = x; if (x.p < min.p) min = x; }
  const last = g[g.length - 1];
  return { n: g.length, current: last.p, currentAt: last.t, mean: sum / g.length, max: max.p, maxAt: max.t, min: min.p, minAt: min.t, from: g[0].t, to: last.t };
}

export interface Closure {
  closeAt: number; prevClose: number; tokenAtClose: number;
  /** the regular open after it: null while the market is still shut */
  openAt: number | null; open: number | null; tokenBeforeOpen: number | null;
  /** while still shut: the token's latest price and when */
  tokenNow: number | null; nowAt: number | null; nextOpen: number | null;
}

const regular = (t: number) => usSession(t * 1000).state === "regular";
/** the last token close at or before `t` (a candle that ended by then), within `within` seconds */
function tokenAt(token: Bar[], t: number, step: number, within = 3600): number | null {
  for (let i = token.length - 1; i >= 0; i--) {
    const end = token[i].t + step;
    if (end <= t) return t - end <= within ? token[i].c : null;
  }
  return null;
}

/**
 * The latest time the US market was shut (from one regular close to the next regular open), on 5-minute candles of
 * the share (with extended hours) and of the token: the share's last regular close and next regular open, and the
 * token's price at both. While the market is still shut, the token's move so far.
 */
export function lastClosure(token5: Bar[], share5: Bar[], nowSec: number): Closure | null {
  const reg = share5.filter((b) => regular(b.t));
  if (!reg.length) return null;
  const last = reg[reg.length - 1], session = usSession(nowSec * 1000);
  if (session.state !== "regular" && last.t + 300 <= nowSec) {
    // shut now: from the last regular close until now
    const tokenAtClose = tokenAt(token5, last.t + 300, 300);
    const end = token5[token5.length - 1];
    if (tokenAtClose == null || !end || end.t + 300 <= last.t + 300) return null;
    return { closeAt: last.t + 300, prevClose: last.c, tokenAtClose, openAt: null, open: null, tokenBeforeOpen: null, tokenNow: end.c, nowAt: Math.min(end.t + 300, nowSec), nextOpen: session.nextOpen };
  }
  for (let i = reg.length - 1; i > 0; i--) {
    if (reg[i].t - reg[i - 1].t <= 3600) continue;
    const before = reg[i - 1], open = reg[i];
    const tokenAtClose = tokenAt(token5, before.t + 300, 300), tokenBeforeOpen = tokenAt(token5, open.t, 300);
    if (tokenAtClose == null || tokenBeforeOpen == null) return null;
    return { closeAt: before.t + 300, prevClose: before.c, tokenAtClose, openAt: open.t, open: open.o, tokenBeforeOpen, tokenNow: null, nowAt: null, nextOpen: null };
  }
  return null;
}

export function shareLines(p: PremiumStats | null, pInterval: number, c: Closure | null, when: When): string[] {
  const L: string[] = [];
  L.push(p
    ? "Token against the share over the chart period (" + intervalName(pInterval) + " candles both have, " + p.n + " of them, " + when(p.from) + " – " + when(p.to) + "; + means the token is above the share): now "
      + signed(p.current) + " (" + when(p.currentAt) + "), average " + signed(p.mean) + ", highest " + signed(p.max) + " at " + when(p.maxAt) + ", lowest " + signed(p.min) + " at " + when(p.minAt) + "."
    : "Token against the share over the chart period: " + NA + " (no share candles overlap the period).");
  if (!c) L.push("Token while the US market was shut, against the share's next opening gap: " + NA + ".");
  else if (c.openAt != null) {
    const moved = (c.tokenBeforeOpen! / c.tokenAtClose - 1) * 100, gap = (c.open! / c.prevClose - 1) * 100;
    L.push("Last time the US market was shut (" + when(c.closeAt) + " regular close – " + when(c.openAt) + " regular open): the token moved " + signed(moved)
      + " while it was shut; the share then opened " + signed(gap) + " from its previous regular close (" + price(c.prevClose) + " to " + price(c.open!) + "); difference " + fix(moved - gap) + " percentage points.");
  } else {
    const moved = (c.tokenNow! / c.tokenAtClose - 1) * 100;
    L.push("The US market has been shut since the regular close at " + when(c.closeAt) + " (share " + price(c.prevClose) + "): the token has moved " + signed(moved)
      + " since then (to " + when(c.nowAt!) + "). The share's opening gap is not known until the next regular open (" + when(c.nextOpen!) + ").");
  }
  return L;
}

// ---- 4. the asker's own -----------------------------------------------------------------------------------------

export interface Print { time: number; price: number; base: number; side: "buy" | "sell"; wallet: string }
export interface Trades { buys: number; bought: number; avgBuy: number | null; sells: number; sold: number; avgSell: number | null; first: number; last: number; since: number }

/** the asker's trades among the tape's recent prints (only the server-verified wallet's) */
export function myTrades(prints: Print[], wallet: string): Trades | null {
  const ok = prints.filter((p) => p && Number.isFinite(p.time) && p.price > 0 && p.base > 0);
  const mine = ok.filter((p) => p.wallet === wallet);
  if (!mine.length) return null;
  let bq = 0, b = 0, sq = 0, s = 0, buys = 0, sells = 0;
  for (const p of mine) if (p.side === "buy") { buys++; b += p.base; bq += p.base * p.price; } else { sells++; s += p.base; sq += p.base * p.price; }
  const times = mine.map((p) => p.time), since = Math.min(...ok.map((p) => p.time));
  return { buys, bought: b, avgBuy: b ? bq / b : null, sells, sold: s, avgSell: s ? sq / s : null, first: Math.min(...times), last: Math.max(...times), since };
}

const sec = (t: number) => (t > 1e12 ? Math.floor(t / 1000) : t);
const amount = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 0 : 4 });

export function tradeLines(t: Trades | null, balance: number | null, now: number | null, tapeSince: number | null, when: When): string[] {
  const L: string[] = [];
  const cover = tapeSince ? " (only trades in the recent tape since " + when(sec(tapeSince)) + ", the same trades the chart marks; older ones are not in it)" : " (only the recent tape the chart marks)";
  if (!t) L.push("The user's own trades in this token" + cover + ": none found.");
  else {
    const parts = [t.buys + " buy" + (t.buys === 1 ? "" : "s") + (t.avgBuy != null ? " of " + amount(t.bought) + " tokens at an average " + price(t.avgBuy) + (now ? " (the price now is " + signed((now / t.avgBuy - 1) * 100) + " from it)" : "") : "")];
    if (t.sells) parts.push(t.sells + " sell" + (t.sells === 1 ? "" : "s") + " of " + amount(t.sold) + " tokens at an average " + price(t.avgSell!)
      + (t.avgBuy != null ? " (" + signed((t.avgSell! / t.avgBuy - 1) * 100) + " against the average buy above; realised only on what was sold)" : ""));
    L.push("The user's own trades in this token" + cover + ": " + parts.join("; ") + "; first " + when(sec(t.first)) + ", latest " + when(sec(t.last)) + ".");
  }
  L.push(balance == null ? "The user's balance of this token on chain: " + NA + "." : balance > 0 ? "The user's wallet holds " + amount(balance) + " of this token on chain now." : "The user's wallet holds none of this token now.");
  return L;
}

/** the drawings a question may carry: the kinds whose prices can be read, and only their points */
const KINDS = ["horizontal", "trend", "ray", "extended", "channel", "fib", "box"] as const;
type Kind = (typeof KINDS)[number];
export interface Drawing { type: Kind; points: { time: number; price: number }[] }
export const MAX_DRAWINGS = 8;
const NEED: Record<Kind, number> = { horizontal: 1, trend: 2, ray: 2, extended: 2, channel: 3, fib: 2, box: 2 };

/** what the browser sent, checked: known kinds, the right number of points, real times and prices; text is dropped */
export function checkDrawings(raw: unknown, nowSec: number): Drawing[] {
  if (!Array.isArray(raw)) return [];
  const out: Drawing[] = [];
  for (const d of raw.slice(0, 40)) {
    if (out.length >= MAX_DRAWINGS) break;
    if (!d || typeof d !== "object") continue;
    const type = (d as { type?: unknown }).type, pts = (d as { points?: unknown }).points;
    if (typeof type !== "string" || !(KINDS as readonly string[]).includes(type) || !Array.isArray(pts)) continue;
    const n = NEED[type as Kind];
    if (pts.length < n) continue;
    const points = pts.slice(0, n).map((p) => ({ time: Number((p as { time?: unknown })?.time), price: Number((p as { price?: unknown })?.price) }));
    if (points.some((p) => !Number.isSafeInteger(p.time) || p.time < 1_500_000_000 || p.time > nowSec + 366 * 86_400 || !Number.isFinite(p.price) || p.price <= 0 || p.price > 1e12)) continue;
    out.push({ type: type as Kind, points });
  }
  return out;
}

const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const lineAt = (a: { time: number; price: number }, b: { time: number; price: number }, t: number) => (b.time === a.time ? null : a.price + ((b.price - a.price) * (t - a.time)) / (b.time - a.time));
const away = (now: number, level: number) => "the price is " + signed((now / level - 1) * 100) + " from it";

/** each drawing read at the latest candle: its price there and how far the latest price is from it */
export function drawingLines(ds: Drawing[], now: number | null, at: number, when: When): string[] {
  if (!ds.length) return [];
  if (!now) return ["Lines the user drew on this chart: the latest price is " + NA + "."];
  const read = (d: Drawing): string | null => {
    const [a, b, c] = d.points;
    switch (d.type) {
      case "horizontal": return "horizontal line at " + price(a.price) + ": " + away(now, a.price);
      case "box": {
        const hi = Math.max(a.price, b.price), lo = Math.min(a.price, b.price);
        return "box " + price(lo) + " – " + price(hi) + ": the price is " + (now > hi ? signed((now / hi - 1) * 100) + " above its top" : now < lo ? signed((now / lo - 1) * 100) + " below its bottom" : "inside it");
      }
      case "fib": {
        const lv = FIB.map((r) => ({ r, p: a.price + (b.price - a.price) * r }));
        const sorted = [...lv].sort((x, y) => x.p - y.p);
        const below = sorted.filter((x) => x.p <= now).pop(), above = sorted.find((x) => x.p > now);
        return "Fibonacci retracement from " + price(a.price) + " to " + price(b.price) + " (levels " + lv.map((x) => x.r + " " + price(x.p)).join(", ") + "): the price is "
          + (below && above ? "between the " + below.r + " and " + above.r + " levels" : below ? signed((now / below.p - 1) * 100) + " beyond the " + below.r + " level" : signed((now / above!.p - 1) * 100) + " beyond the " + above!.r + " level");
      }
      case "channel": {
        const base = lineAt(a, b, at), off = lineAt(a, b, c.time);
        if (base == null || off == null) return null;
        const other = base + (c.price - off), hi = Math.max(base, other), lo = Math.min(base, other);
        if (!(lo > 0)) return null;
        return "parallel channel, at the latest candle " + price(lo) + " – " + price(hi) + ": the price is " + (now > hi ? signed((now / hi - 1) * 100) + " above it" : now < lo ? signed((now / lo - 1) * 100) + " below it" : "inside it");
      }
      default: {
        const name = d.type === "trend" ? "trend line" : d.type === "ray" ? "ray" : "extended line";
        const start = Math.min(a.time, b.time), end = Math.max(a.time, b.time);
        if (d.type === "trend" && (at < start || at > end)) return name + " from " + price(a.price) + " (" + when(a.time) + ") to " + price(b.price) + " (" + when(b.time) + "), not reaching the latest candle";
        if (d.type === "ray" && at < a.time) return null;
        const v = lineAt(a, b, at);
        return v != null && v > 0 ? name + " at " + price(v) + " at the latest candle: " + away(now, v) : null;
      }
    }
  };
  const L = ds.map(read).filter((x): x is string => !!x);
  return L.length ? ["Lines the user drew on this chart (sent from their own browser, read on a linear price scale; the user's own marks, not levels the market confirmed): " + L.join("; ") + "."] : [];
}

// ---- similar past patterns ------------------------------------------------------------------------------------------

export interface SimilarityReport {
  matches?: { start_time: number; end_time: number; score: number }[];
  summary_stats?: Record<string, { sample_count: number; up_count: number; avg_return_pct: number; median_return_pct: number }>;
}
/** the similarity search's timeframe for a chart interval */
export const FRAME_OF: Record<number, string> = { 1: "1s", 15: "15s", 60: "1m", 300: "5m", 900: "15m", 3600: "1h", 14400: "4h", 86400: "1d" };

export function similarityLines(r: SimilarityReport | null, horizons: number[], window: number, interval: number, series: string, when: When): string[] {
  const stats = r?.summary_stats, matches = r?.matches || [];
  if (!r || !stats || !matches.length) return [];
  const iv = intervalName(interval);
  const after = horizons.map((h) => {
    const s = stats[String(h)];
    return s && s.sample_count ? "after " + h + " candles " + s.up_count + " of " + s.sample_count + " rose, average " + signed(s.avg_return_pct) + ", median " + signed(s.median_return_pct) : null;
  }).filter(Boolean);
  if (!after.length) return [];
  return ["Similar past patterns (Everytick's similarity search on " + series + ", the last " + window + " " + iv + " candles' shape; past statistics on a small sample, not a forecast): closest matches "
    + matches.slice(0, 3).map((m) => when(m.start_time) + " – " + when(m.end_time) + " (score " + fix(m.score) + ")").join(", ") + "; what followed them: " + after.join("; ") + "."];
}
