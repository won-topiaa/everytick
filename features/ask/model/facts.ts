/**
 * Ask (the Plaza tab's AI chat, owner 3 Dec 2026: "while trading, open the Plaza chat and ask what happened in this
 * chart period, or about the company behind a stock token"). What the model is given about the screen: the chart
 * period as our own candles show it, the token's numbers, and recent headlines, written as one data block. The
 * model answers from these; it is told to say so when they do not explain a move.
 * Shared by server and browser; nothing here reaches the network.
 */

/** a question: at most this many characters */
export const ASK_MAX = 500;
/** earlier turns sent with a question */
export const HISTORY_TURNS = 6;
/** the candles taken as "the chart period": about what a chart shows when it opens */
export const PERIOD_BARS = 150;

export interface Bar { t: number; o: number; h: number; l: number; c: number; v: number }
export interface Move { t: number; pct: number }
export interface ChartFacts {
  interval: number; bars: number; from: number; to: number;
  open: number; close: number; changePct: number;
  high: number; highAt: number; low: number; lowAt: number;
  /** the three bars that rose most and fell most, open to close */
  bigUp: Move[]; bigDown: Move[];
  /** bars whose volume was at least three times the period's median */
  spikes: { t: number; ratio: number }[];
  /** price zones the period turned at more than once: below the last close (support) and above it (resistance), nearest first */
  support: Level[]; resistance: Level[];
  /** simple averages of the last 20 and 50 closes (null when the period is shorter) */
  avg20: number | null; avg50: number | null;
}
export interface Level { price: number; touches: number; lastAt: number }

/** a swing high or low: the highest high (lowest low) of the bars `k` either side of it */
function swings(bars: Bar[], k = 2): { price: number; t: number }[] {
  const out: { price: number; t: number }[] = [];
  for (let i = k; i < bars.length - k; i++) {
    const near = bars.slice(i - k, i + k + 1);
    if (near.every((b) => b.h <= bars[i].h)) out.push({ price: bars[i].h, t: bars[i].t });
    if (near.every((b) => b.l >= bars[i].l)) out.push({ price: bars[i].l, t: bars[i].t });
  }
  return out;
}

/**
 * How close two turns must be to count as one zone: half the period's median candle range (as a share of price),
 * between 0.1% and 1%. A one-minute chart's zones are narrow, a daily chart's wide.
 */
export function zoneWidth(bars: Bar[]): number {
  const r = bars.map((b) => (b.h - b.l) / b.c).filter((x) => x > 0).sort((a, b) => a - b);
  const median = r.length ? r[Math.floor(r.length / 2)] : 0.006;
  return Math.min(0.01, Math.max(0.001, median / 2));
}

/**
 * Support and resistance as the chart shows them: swing highs and lows within `tol` of each other are one zone, and a
 * zone the price turned at two or more times is kept. Below the last close it is support, above it resistance.
 */
export function keyLevels(bars: Bar[], close: number, tol = zoneWidth(bars), keep = 3): { support: Level[]; resistance: Level[] } {
  const pts = swings(bars).sort((a, b) => a.price - b.price);
  const zones: { prices: number[]; times: number[] }[] = [];
  for (const p of pts) {
    const z = zones.at(-1);
    const mid = z ? z.prices.reduce((x, y) => x + y, 0) / z.prices.length : 0;
    // measured from the zone's lowest turn, so a zone never creeps wider than `tol`
    if (z && p.price - z.prices[0] <= mid * tol) { z.prices.push(p.price); z.times.push(p.t); }
    else zones.push({ prices: [p.price], times: [p.t] });
  }
  const levels = zones.filter((z) => z.prices.length >= 2)
    .map((z) => ({ price: z.prices.reduce((x, y) => x + y, 0) / z.prices.length, touches: z.prices.length, lastAt: Math.max(...z.times) }));
  return {
    support: levels.filter((l) => l.price < close).sort((a, b) => b.price - a.price).slice(0, keep),
    resistance: levels.filter((l) => l.price > close).sort((a, b) => a.price - b.price).slice(0, keep),
  };
}
const average = (xs: number[], n: number) => (xs.length >= n ? xs.slice(-n).reduce((a, b) => a + b, 0) / n : null);

/**
 * Candles from our candle API's columns (seconds, open, high, low, close, volume). A wick more than three times past
 * its own body (a stray print: one BONK minute showed a high 1,700 times its close) is cut back to the body, so the
 * period's high and low are prices that traded.
 */
export function barsFromCols(cols: { t?: number[]; o?: number[]; h?: number[]; l?: number[]; c?: number[]; v?: number[] } | null | undefined): Bar[] {
  const t = cols?.t || [];
  const out: Bar[] = [];
  for (let i = 0; i < t.length; i++) {
    const b = { t: t[i], o: cols!.o![i], h: cols!.h![i], l: cols!.l![i], c: cols!.c![i], v: cols!.v?.[i] ?? 0 };
    if (![b.t, b.o, b.h, b.l, b.c].every((x) => Number.isFinite(x) && x > 0)) continue;
    const top = Math.max(b.o, b.c), bottom = Math.min(b.o, b.c);
    if (b.h > top * 3) b.h = top;
    if (b.l < bottom / 3) b.l = bottom;
    out.push(b);
  }
  return out.sort((a, b) => a.t - b.t);
}

/** the chart period's story in numbers: the last `keep` bars */
export function chartFacts(all: Bar[], interval: number, keep = PERIOD_BARS): ChartFacts | null {
  const bars = all.slice(-keep);
  if (bars.length < 2) return null;
  let hi = bars[0], lo = bars[0];
  for (const b of bars) { if (b.h > hi.h) hi = b; if (b.l < lo.l) lo = b; }
  const first = bars[0], last = bars[bars.length - 1];
  const moves = bars.map((b) => ({ t: b.t, pct: ((b.c - b.o) / b.o) * 100 }));
  const up = moves.filter((m) => m.pct > 0).sort((a, b) => b.pct - a.pct).slice(0, 3);
  const down = moves.filter((m) => m.pct < 0).sort((a, b) => a.pct - b.pct).slice(0, 3);
  const vols = bars.map((b) => b.v).filter((v) => v > 0).sort((a, b) => a - b);
  const median = vols.length ? vols[Math.floor(vols.length / 2)] : 0;
  const spikes = median > 0
    ? bars.filter((b) => b.v >= median * 3).map((b) => ({ t: b.t, ratio: b.v / median })).sort((a, b) => b.ratio - a.ratio).slice(0, 3)
    : [];
  const closes = bars.map((b) => b.c);
  return {
    interval, bars: bars.length, from: first.t, to: last.t,
    open: first.o, close: last.c, changePct: ((last.c - first.o) / first.o) * 100,
    high: hi.h, highAt: hi.t, low: lo.l, lowAt: lo.t, bigUp: up, bigDown: down, spikes,
    ...keyLevels(bars, last.c), avg20: average(closes, 20), avg50: average(closes, 50),
  };
}

/** "15m", "1h", "1D": an interval as the chart names it */
export function intervalName(sec: number): string {
  if (sec >= 86_400 && sec % 86_400 === 0) return sec / 86_400 === 7 ? "1W" : sec / 86_400 + "D";
  if (sec >= 3600 && sec % 3600 === 0) return sec / 3600 + "h";
  if (sec >= 60 && sec % 60 === 0) return sec / 60 + "m";
  return sec + "s";
}
/** the zone the data block writes times in: KST when the question is Korean, so the model never converts */
export type Zone = "UTC" | "KST";
/** a time (unix seconds) as the data block writes it in a zone */
export const timeIn = (z: Zone) => (t: number) => new Date((t + (z === "KST" ? 9 * 3600 : 0)) * 1000).toISOString().slice(0, 16).replace("T", " ") + " " + z;
let when = timeIn("UTC");
/** Korean when the text has Hangul */
export const isKorean = (text: string) => /[\u3131-\u318e\uac00-\ud7a3]/.test(text);
const num = (n: number) => (Math.abs(n) >= 1 ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : n.toPrecision(4));
const pct = (n: number) => (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
const usd = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : n >= 1e9 ? "$" + (n / 1e9).toFixed(2) + "B" : n >= 1e6 ? "$" + (n / 1e6).toFixed(2) + "M" : n >= 1e3 ? "$" + (n / 1e3).toFixed(1) + "K" : "$" + n.toFixed(2));

export interface Subject {
  symbol: string; name: string; assetClass: "meme" | "stock" | "preipo";
  /** the share's own ticker for a tokenized stock ("NVDA" for NVDAx) */
  ticker?: string | null; issuer?: string | null; sector?: string | null;
}
export interface TokenNumbers {
  price?: number | null; mcap?: number | null; liquidity?: number | null; holders?: number | null;
  change1h?: number | null; change24h?: number | null; vol24h?: number | null; createdAt?: number | null;
  launchpad?: string | null; dev_pct?: number | null; top10_pct?: number | null;
}
export interface Headline { title: string; source?: string; time?: number; url?: string | null }

/** the data block the model answers from */
/** `more`: lines for the kind of asset (stock.ts: the market's session, the share's price, releases, the issuer) */
export function factsText(s: Subject, t: TokenNumbers | null, chart: ChartFacts | null, news: Headline[], now = Date.now(), tz: Zone = "UTC", more: string[] = []): string {
  when = timeIn(tz);
  const L: string[] = [];
  const weekday = new Date(now + (tz === "KST" ? 9 * 3600_000 : 0)).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  L.push("As of " + when(Math.floor(now / 1000)) + ", " + weekday + ".");
  const kind = s.assetClass === "stock" ? "tokenized stock" + (s.issuer ? " (" + s.issuer + ")" : "") + (s.ticker ? " tracking " + s.ticker : "")
    : s.assetClass === "preipo" ? "Pre-IPO token tracking a private company" : "Solana token";
  L.push("Asset: " + s.name + " (" + s.symbol + "), " + kind + (s.sector ? ", sector " + s.sector : "") + ".");
  if (t) {
    const parts = [
      t.price ? "price $" + num(t.price) : null,
      t.change1h != null ? "1h " + pct(t.change1h) : null,
      t.change24h != null ? "24h " + pct(t.change24h) : null,
      usd(t.vol24h) && "24h volume " + usd(t.vol24h),
      usd(t.mcap) && "market cap of the token supply " + usd(t.mcap),
      usd(t.liquidity) && "pool liquidity " + usd(t.liquidity),
      t.holders ? t.holders.toLocaleString("en-US") + " holders" : null,
      t.createdAt ? "token created " + when(Math.floor(t.createdAt / 1000)).slice(0, 10) : null,
      t.launchpad ? "launched on " + t.launchpad : null,
      s.assetClass === "meme" && t.dev_pct != null ? "creator holds " + t.dev_pct.toFixed(1) + "%" : null,
      s.assetClass === "meme" && t.top10_pct != null ? "top 10 wallets hold " + t.top10_pct.toFixed(1) + "%" : null,
    ].filter(Boolean);
    if (parts.length) L.push("Now: " + parts.join(", ") + ".");
  }
  if (chart) {
    L.push("Chart period: " + chart.bars + " " + intervalName(chart.interval) + " candles from " + when(chart.from) + " to " + when(chart.to)
      + ". Opened " + num(chart.open) + ", last " + num(chart.close) + " (" + pct(chart.changePct) + "). High " + num(chart.high) + " at " + when(chart.highAt)
      + ", low " + num(chart.low) + " at " + when(chart.lowAt) + ".");
    if (chart.bigUp.length) L.push("Biggest rising candles: " + chart.bigUp.map((m) => when(m.t) + " " + pct(m.pct)).join("; ") + ".");
    if (chart.bigDown.length) L.push("Biggest falling candles: " + chart.bigDown.map((m) => when(m.t) + " " + pct(m.pct)).join("; ") + ".");
    if (chart.spikes.length) L.push("Volume spikes: " + chart.spikes.map((x) => when(x.t) + " " + x.ratio.toFixed(1) + "x the median").join("; ") + ".");
    const lv = (l: Level) => num(l.price) + " (" + l.touches + " turns, last " + when(l.lastAt) + ")";
    L.push("Price zones the chart turned at more than once: support " + (chart.support.length ? chart.support.map(lv).join("; ") : "none below the last price")
      + "; resistance " + (chart.resistance.length ? chart.resistance.map(lv).join("; ") : "none above the last price") + ".");
    const avgs = [chart.avg20 != null ? "20-candle average " + num(chart.avg20) : null, chart.avg50 != null ? "50-candle average " + num(chart.avg50) : null].filter(Boolean);
    const side = (a: number | null, n: number) => (a == null ? null : (chart.close >= a ? "above" : "below") + " the " + n + "-candle average");
    if (avgs.length) L.push(avgs.join(", ") + "; last price is " + [side(chart.avg20, 20), side(chart.avg50, 50)].filter(Boolean).join(" and ") + ".");
  } else L.push("Chart period: no candles available.");
  L.push(...more);
  if (news.length) {
    L.push("Recent headlines (newest first):");
    for (const h of news.slice(0, 8)) L.push("- " + (h.time ? when(Math.floor(h.time / 1000)) + " " : "") + h.title.replace(/\s+/g, " ").slice(0, 200) + (h.source ? " (" + h.source + ")" : ""));
  } else L.push("Recent headlines: none found.");
  return L.join("\n");
}

/** why a question cannot be asked, in words for the person typing; null when it can */
export function refuseQuestion(q: string): string | null {
  const t = q.trim();
  if (!t) return "Type a question first.";
  if (t.length > ASK_MAX) return "Keep it under " + ASK_MAX + " characters.";
  return null;
}
