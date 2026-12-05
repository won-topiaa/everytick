/**
 * Ask: what the chart's own studies say about the period a question is about, and the same period at longer
 * timeframes. Everything is computed here from our candles with the chart's indicator code (lib/chart/indicators.js:
 * RSI and ATR with Wilder smoothing over 14, Bollinger Bands 20 · 2σ, VWAP anchored to the UTC day), so the numbers
 * match the chart's study panes. Nothing comes from the browser but the period's two ends, and a figure the candles
 * cannot support is written as "not enough candles", never estimated. Descriptive only: no signal words.
 */
import { calculateStudies } from "../../../lib/chart/indicators.js";
import { PERIOD_BARS, intervalName, type Bar } from "./facts.ts";
import { RANGE_MAX_BARS, periodError, periodInterval, type PeriodError } from "./period.ts";

export { RANGE_MAX_BARS };
/** the candles the studies read: enough before the period for the 20- and 14-candle studies to settle */
const WARMUP = 200;
/** the timeframes the multi-timeframe summary may use, longer than the chart's own */
const FRAMES = [900, 3600, 14_400, 86_400];
/** a longer timeframe is shown only when it holds this many whole candles */
const FRAME_MIN = 15;

/** view: on screen; selection: drawn on the chart; custom: start and end the user set in the Ask box */
export interface AskRange { from: number; to: number; kind: "view" | "selection" | "custom" }

/**
 * A period the user set (kind "custom"), checked here whatever the browser checked, with the interval to read it on.
 * Never null-and-carry-on: a period that cannot be read is an error the user sees.
 */
export function checkCustom(raw: unknown, chartInterval: number, nowSec: number):
  { ok: true; range: AskRange; interval: number } | { ok: false; error: PeriodError } {
  const r = raw && typeof raw === "object" ? raw as Record<string, unknown> : null;
  const bad = periodError(r ? { from: r.from, to: r.to } : null, nowSec);
  if (bad) return { ok: false, error: bad };
  const range = { from: r!.from as number, to: r!.to as number, kind: "custom" as const };
  const interval = periodInterval(range, chartInterval);
  return interval ? { ok: true, range, interval } : { ok: false, error: "long" };
}

/** a period the user set that holds fewer than two of our candles: said so, never swapped for the latest candles */
export class PeriodUnavailable extends Error {
  readonly earliest: number | null;
  readonly latest: number | null;
  constructor(earliest: number | null, latest: number | null) { super("No candles in the period"); this.name = "PeriodUnavailable"; this.earliest = earliest; this.latest = latest; }
}

/**
 * The period the browser says is on screen (or selected), checked: whole seconds, in order, not in the future, at
 * most RANGE_MAX_BARS candles of the interval long. Anything else is null, and the question uses the last
 * PERIOD_BARS candles as before.
 */
export function checkRange(raw: unknown, interval: number, nowSec: number): AskRange | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.kind === "custom") return null;
  const from = r.from, to = r.to;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) return null;
  const f = from as number, t = to as number;
  if (f <= 1_500_000_000 || t <= f || t > nowSec + interval) return null;
  if ((t - f) / interval + 1 > RANGE_MAX_BARS) return null;
  return { from: f, to: t, kind: r.kind === "selection" ? "selection" : "view" };
}

/**
 * The candles of a period and the ones before it (for the studies to settle). `note` says how the period differs from
 * the one asked for: it began before the candles we hold, or held too few candles and the default period was used.
 */
export function periodBars(all: Bar[], range: AskRange | null, keep = PERIOD_BARS): { bars: Bar[]; upto: Bar[]; note: string | null } {
  if (range) {
    const bars = all.filter((b) => b.t >= range.from && b.t <= range.to);
    if (bars.length >= 2) {
      const end = all.indexOf(bars[bars.length - 1]);
      const upto = all.slice(Math.max(0, end + 1 - bars.length - WARMUP), end + 1);
      const early = all.length && range.from < all[0].t;
      return { bars, upto, note: early ? "The period asked about starts before the earliest candle available here; it is covered from the earliest one." : null };
    }
    if (range.kind === "custom") throw new PeriodUnavailable(all[0]?.t ?? null, all[all.length - 1]?.t ?? null);
    const bars2 = all.slice(-keep);
    return { bars: bars2, upto: all.slice(-(keep + WARMUP)), note: "The period asked about holds fewer than two candles available here; the latest " + bars2.length + " candles are used instead." };
  }
  return { bars: all.slice(-keep), upto: all.slice(-(keep + WARMUP)), note: null };
}

export interface PeriodStudies {
  rsi: number | null; atr: number | null; atrPct: number | null;
  /** where the last close sits between the lower (0%) and upper (100%) band, and the bands' width as a share of the middle */
  bbPos: number | null; bbWidthPct: number | null;
  vwap: number | null; vsVwapPct: number | null;
  /** closes higher (positive) or lower (negative) than the one before, in a row up to the last candle */
  streak: number;
  /** the last close against the period's highest high, and against its lowest low */
  fromHighPct: number; fromLowPct: number;
  /** the last 20 candles' average volume against the 20 before them (null when the period is shorter than 40 or had none) */
  volRatio: number | null;
  /** the period's closes: the share of them above their own 20-candle average */
  aboveAvgPct: number | null;
}

const last = (values: (number | null)[] | undefined) => {
  const v = values?.[values.length - 1];
  return v == null || !Number.isFinite(v) ? null : v;
};
const rows = (bars: Bar[]) => bars.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v }));

/** the chart's RSI 14, ATR 14, Bollinger 20 · 2 and UTC-day VWAP at the last candle of `upto`, and the period's shape */
export function periodStudies(bars: Bar[], upto: Bar[], interval: number): PeriodStudies | null {
  if (bars.length < 2 || !upto.length) return null;
  const [rsi, atr, bb, vwap, avg] = calculateStudies(rows(upto), ["rsi", "atr", "bb", "vwap", "sma"], { intervalSec: interval });
  const close = upto[upto.length - 1].c;
  const a = last(atr.lines[0]?.values), mid = last(bb.lines[0]?.values), hi = last(bb.lines[1]?.values), lo = last(bb.lines[2]?.values);
  const vw = last(vwap.lines[0]?.values);
  let streak = 0;
  for (let i = bars.length - 1; i > 0; i--) {
    const d = Math.sign(bars[i].c - bars[i - 1].c);
    if (!d || (streak && Math.sign(streak) !== d)) break;
    streak += d;
  }
  const high = Math.max(...bars.map((b) => b.h)), low = Math.min(...bars.map((b) => b.l));
  const vols = bars.map((b) => b.v);
  const recent = vols.slice(-20), before = vols.slice(-40, -20);
  const mean = (xs: number[]) => xs.reduce((x, y) => x + y, 0) / xs.length;
  const volRatio = before.length === 20 && mean(before) > 0 ? mean(recent) / mean(before) : null;
  // the period's own candles against the 20-candle average where it exists
  const offset = upto.length - bars.length, sma = avg.lines[0]?.values ?? [];
  let n = 0, above = 0;
  for (let i = 0; i < bars.length; i++) { const v = sma[offset + i]; if (v != null) { n++; if (bars[i].c > v) above++; } }
  return {
    rsi: last(rsi.lines[0]?.values), atr: a, atrPct: a == null ? null : (a / close) * 100,
    bbPos: hi == null || lo == null || hi === lo ? null : ((close - lo) / (hi - lo)) * 100,
    bbWidthPct: hi == null || lo == null || !mid ? null : ((hi - lo) / mid) * 100,
    vwap: vw, vsVwapPct: vw ? ((close - vw) / vw) * 100 : null,
    streak, fromHighPct: ((close - high) / high) * 100, fromLowPct: ((close - low) / low) * 100,
    volRatio, aboveAvgPct: n >= 10 ? (above / n) * 100 : null,
  };
}

/** candles of `interval` folded into candles of `frame` (UTC-aligned), the last one possibly still forming */
export function fold(bars: Bar[], frame: number): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    const t = Math.floor(b.t / frame) * frame, o = out[out.length - 1];
    if (o && o.t === t) { o.h = Math.max(o.h, b.h); o.l = Math.min(o.l, b.l); o.c = b.c; o.v += b.v; }
    else out.push({ ...b, t });
  }
  return out;
}

export interface FrameSummary { frame: number; bars: number; changePct: number; vsAvg20: "above" | "below" | null; rsi: number | null; forming: boolean }

/**
 * The period's end seen at up to two longer timeframes, folded from the candles we already hold (no further
 * requests): the move over the last 20 of them, the last close against their 20-candle average, and their RSI 14.
 * A timeframe with fewer than FRAME_MIN candles is left out.
 */
export function frameSummaries(upto: Bar[], interval: number, now: number): FrameSummary[] {
  const out: FrameSummary[] = [];
  for (const frame of FRAMES) {
    if (frame <= interval || frame % interval || out.length >= 2) continue;
    const f = fold(upto, frame);
    if (f.length < FRAME_MIN) continue;
    const [rsi, avg] = calculateStudies(rows(f), ["rsi", "sma"], { intervalSec: frame });
    const tail = f.slice(-20), close = f[f.length - 1].c, a = last(avg.lines[0]?.values);
    out.push({
      frame, bars: f.length, changePct: ((close - tail[0].o) / tail[0].o) * 100,
      vsAvg20: a == null ? null : close >= a ? "above" : "below", rsi: last(rsi.lines[0]?.values),
      forming: f[f.length - 1].t + frame > now,
    });
  }
  return out;
}

const fix = (n: number, d = 1) => n.toFixed(d);
const signed = (n: number) => (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
const price = (n: number) => (Math.abs(n) >= 1 ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : n.toPrecision(4));
const NONE = "not enough candles";

/** the studies and the longer timeframes as lines for the data block */
export function studyLines(s: PeriodStudies | null, frames: FrameSummary[], interval: number, range: AskRange | null, note: string | null): string[] {
  const L: string[] = [];
  L.push(range ? "The chart period below is the " + (range.kind === "custom" ? "period the user set themselves (start and end typed in)" : range.kind === "selection" ? "range the user selected on the chart" : "range visible on the user's chart") + "."
    : "The chart period below is the latest " + PERIOD_BARS + " candles (no range was sent from the chart).");
  if (note) L.push(note);
  if (!s) return L;
  const iv = intervalName(interval);
  L.push("Chart studies at the period's last " + iv + " candle (computed here from these candles, as the chart's study panes do): "
    + [
      "RSI 14 (Wilder) " + (s.rsi == null ? NONE : fix(s.rsi)),
      "ATR 14 " + (s.atr == null ? NONE : price(s.atr) + " (" + fix(s.atrPct!, 2) + "% of the last close)"),
      "Bollinger 20 · 2σ: last close at " + (s.bbPos == null ? NONE : fix(s.bbPos, 0) + "% of the way from the lower to the upper band, bands " + fix(s.bbWidthPct!, 2) + "% wide"),
      "UTC-day VWAP " + (s.vwap == null ? NONE : price(s.vwap) + ", last close " + signed(s.vsVwapPct!) + " from it"),
    ].join("; ") + ".");
  L.push("Period shape: " + [
    s.streak ? Math.abs(s.streak) + " " + (s.streak > 0 ? "higher" : "lower") + " closes in a row up to the last candle" : "the last close was unchanged from the one before",
    "last close " + signed(s.fromHighPct) + " from the period's high and " + signed(s.fromLowPct) + " from its low",
    s.aboveAvgPct == null ? null : fix(s.aboveAvgPct, 0) + "% of the period's closes were above their 20-candle average",
    "last 20 candles' average volume " + (s.volRatio == null ? NONE + " to compare" : fix(s.volRatio, 2) + "x the 20 before them"),
  ].filter(Boolean).join("; ") + ".");
  if (frames.length) {
    L.push("Longer timeframes up to the period's end (folded from the same candles): " + frames.map((f) => intervalName(f.frame) + ": "
      + signed(f.changePct) + " over the last " + Math.min(20, f.bars) + " candles, last close " + (f.vsAvg20 ?? NONE + " for the") + " 20-candle average"
      + ", RSI 14 " + (f.rsi == null ? NONE : fix(f.rsi)) + (f.forming ? " (last candle still forming)" : "")).join("; ") + ".");
  } else L.push("Longer timeframes: not enough candles here to fold into a longer timeframe.");
  return L;
}
