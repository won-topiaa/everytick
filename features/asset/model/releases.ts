/**
 * Scheduled US data releases (CPI, jobs, PCE, GDP, the Fed …) and how price moved around past ones.
 *
 * Pure: parsing of the official schedules, the catalogue of indicators, and the reaction maths. Fetching and
 * caching live in features/asset/server/releases.ts.
 *
 * Sources are the publishers themselves: the BLS release calendar (.ics), BEA's release_dates.json and the
 * Fed's FOMC calendar. Published values come from FRED. None of them carries a market forecast, so reactions
 * are split by what the print did against the one before (or by the Fed's decision) — not by beat / miss.
 */

export type Asset = "BTC" | "SPX" | "NDX";
export const ASSETS: { id: Asset; name: string; source: string }[] = [
  { id: "BTC", name: "BTC", source: "Coinbase BTC-USD, 5-minute bars" },
  { id: "SPX", name: "S&P 500", source: "Hyperliquid xyz:SP500 perp" },
  { id: "NDX", name: "Nasdaq 100", source: "Hyperliquid xyz:XYZ100 perp" },
];
/** minutes after the release at which the move is measured */
export const WINDOWS = [15, 60, 240] as const;
export type Win = (typeof WINDOWS)[number];

export interface Indicator {
  id: string;
  name: string;               // chip / chart label
  full: string;               // what it is
  agency: "BLS" | "BEA" | "Fed";
  match: RegExp;              // title in the agency's own schedule
  tier: 1 | 2;                // 1: moves markets every time
  /** the published number: FRED series and how to read it */
  series?: { id: string; how: "mom" | "diff" | "level"; lag: number; unit: string; label: string; digits: number; scale?: number };
  /** words for the split */
  split?: { up: string; down: string; flat?: string };
}
export const INDICATORS: Indicator[] = [
  { id: "cpi", name: "CPI", full: "Consumer Price Index", agency: "BLS", match: /^Consumer Price Index$/i, tier: 1, series: { id: "CPIAUCSL", how: "mom", lag: 1, unit: "% m/m", label: "CPI m/m", digits: 2 }, split: { up: "Hotter than last print", down: "Cooler than last print" } },
  { id: "jobs", name: "Jobs", full: "Employment Situation (nonfarm payrolls, unemployment)", agency: "BLS", match: /^Employment Situation$/i, tier: 1, series: { id: "PAYEMS", how: "diff", lag: 1, unit: "K jobs", label: "Payrolls change", digits: 0 }, split: { up: "More jobs than last print", down: "Fewer jobs than last print" } },
  { id: "ppi", name: "PPI", full: "Producer Price Index", agency: "BLS", match: /^Producer Price Index$/i, tier: 2, series: { id: "PPIFIS", how: "mom", lag: 1, unit: "% m/m", label: "PPI final demand m/m", digits: 2 }, split: { up: "Hotter than last print", down: "Cooler than last print" } },
  { id: "jolts", name: "JOLTS", full: "Job Openings and Labor Turnover", agency: "BLS", match: /^Job Openings and Labor Turnover Survey$/i, tier: 2, series: { id: "JTSJOL", how: "level", lag: 2, unit: "M openings", label: "Job openings", digits: 2, scale: 0.001 }, split: { up: "More openings than last print", down: "Fewer openings than last print" } },
  { id: "eci", name: "ECI", full: "Employment Cost Index", agency: "BLS", match: /^Employment Cost Index$/i, tier: 2 },
  { id: "pce", name: "PCE", full: "Personal Income and Outlays (PCE inflation)", agency: "BEA", match: /^Personal Income and Outlays$/i, tier: 1, series: { id: "PCEPILFE", how: "mom", lag: 1, unit: "% m/m", label: "Core PCE m/m", digits: 2 }, split: { up: "Hotter than last print", down: "Cooler than last print" } },
  { id: "gdp", name: "GDP", full: "Gross Domestic Product", agency: "BEA", match: /^Gross Domestic Product$/i, tier: 1 },
  { id: "trade", name: "Trade", full: "International Trade in Goods and Services", agency: "BEA", match: /^U\.S\. International Trade in Goods and Services$/i, tier: 2 },
  { id: "fomc", name: "Fed", full: "FOMC rate decision", agency: "Fed", match: /^FOMC$/, tier: 1, series: { id: "DFEDTARU", how: "level", lag: 0, unit: "%", label: "Target rate (upper)", digits: 2 }, split: { up: "Hike", down: "Cut", flat: "Hold" } },
];
export const indicator = (id: string) => INDICATORS.find((i) => i.id === id) || null;

export interface Release { id: string; time: number }           // unix seconds

// ---- time: the agencies publish in US Eastern time --------------------------------------------------------
/** Unix seconds for a wall-clock time in New York (handles daylight saving without a table). */
export function easternToUnix(y: number, mo: number, d: number, h: number, mi: number): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi) / 1000;
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const shown = (t: number) => { const p = Object.fromEntries(fmt.formatToParts(new Date(t * 1000)).map((x) => [x.type, x.value])); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) / 1000; };
  // New York shows `guess` some hours earlier; move forward by that gap (twice, for times next to a clock change)
  let t = guess + (guess - shown(guess));
  t += guess - shown(t);
  return t;
}

// ---- schedules ---------------------------------------------------------------------------------------------
/** BLS release calendar (.ics): DTSTART;TZID=US-Eastern:20260115T083000 + SUMMARY. */
export function parseBlsIcs(text: string): Release[] {
  const out: Release[] = [];
  const body = text.replace(/\r\n[ \t]/g, "").replace(/\r/g, "");
  for (const ev of body.split("BEGIN:VEVENT").slice(1)) {
    const name = /^SUMMARY:(.*)$/m.exec(ev)?.[1]?.trim().replace(/\\,/g, ",");
    const at = /^DTSTART(?:;TZID=[^:]*)?:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/m.exec(ev);
    if (!name || !at) continue;
    const ind = INDICATORS.find((i) => i.agency === "BLS" && i.match.test(name));
    if (ind) out.push({ id: ind.id, time: easternToUnix(+at[1], +at[2], +at[3], +at[4], +at[5]) });
  }
  return out;
}
/** BEA release_dates.json: { "<release name>": { release_dates: ["2026-01-29T13:30:00+00:00", …] } }. */
export function parseBea(json: unknown): Release[] {
  const out: Release[] = [];
  if (!json || typeof json !== "object") return out;
  for (const [name, v] of Object.entries(json as Record<string, unknown>)) {
    const ind = INDICATORS.find((i) => i.agency === "BEA" && i.match.test(name));
    const dates = (v as { release_dates?: unknown })?.release_dates;
    if (!ind || !Array.isArray(dates)) continue;
    for (const d of dates) { const t = Date.parse(String(d)); if (Number.isFinite(t)) out.push({ id: ind.id, time: Math.floor(t / 1000) }); }
  }
  return out;
}
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const monthOf = (s: string) => MONTHS.findIndex((m) => m.startsWith(s.trim().toLowerCase().slice(0, 3))) + 1;
/**
 * The Fed's FOMC calendar page: a block per year, a row per meeting ("January" / "27-28", "Apr/May" / "30-1").
 * The decision is announced at 2:00 pm Eastern on the last day. Unscheduled meetings and notation votes are skipped.
 */
export function parseFomc(html: string): Release[] {
  const out: Release[] = [];
  const heads = [...html.matchAll(/>(\d{4}) FOMC Meetings</g)].map((m) => ({ year: +m[1], at: m.index! })).sort((a, b) => a.at - b.at);
  heads.forEach((h, i) => {
    const block = html.slice(h.at, heads[i + 1]?.at ?? html.length);
    const row = /fomc-meeting__month[^>]*>\s*<strong>([^<]+)<\/strong>\s*<\/div>\s*<div[^>]*fomc-meeting__date[^>]*>([^<]+)</g;
    for (const m of block.matchAll(row)) {
      const dates = m[2];
      if (/unscheduled|notation|cancel/i.test(dates)) continue;
      const months = m[1].split("/"), days = (dates.match(/\d+/g) || []).map(Number);
      if (!days.length) continue;
      const month = monthOf(months[months.length - 1]), day = days[days.length - 1];
      if (!month || day < 1 || day > 31) continue;
      out.push({ id: "fomc", time: easternToUnix(h.year, month, day, 14, 0) });
    }
  });
  return out;
}
/** One list, oldest first, without the duplicates the agencies' files contain. */
export function mergeSchedule(...lists: Release[][]): Release[] {
  const seen = new Set<string>();
  return lists.flat().filter((r) => { const k = r.id + ":" + r.time; if (seen.has(k) || !Number.isFinite(r.time)) return false; seen.add(k); return true; }).sort((a, b) => a.time - b.time);
}

// ---- the published number ---------------------------------------------------------------------------------
export interface Obs { date: string; value: number }            // date: yyyy-mm-dd (period start)
/** FRED's graph CSV: "observation_date,SERIES" then rows; blanks and "." are missing values. */
export function parseFredCsv(text: string): Obs[] {
  const out: Obs[] = [];
  for (const line of text.split("\n").slice(1)) {
    const [date, raw] = line.trim().split(",");
    const value = Number(raw);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date || "") && raw !== "" && raw !== "." && Number.isFinite(value)) out.push({ date, value });
  }
  return out;
}
/** Releases in this window were rescheduled, merged or cancelled (the 2025 federal shutdown): the month-before rule does not hold there. */
const DISRUPTED: [number, number] = [Date.UTC(2025, 9, 1) / 1000, Date.UTC(2026, 1, 1) / 1000];

export interface Print { value: number | null; previous: number | null; dir: "up" | "down" | "flat" | null }
/**
 * What a release published and what the one before it had, from the series as it stands today (revised data —
 * the figure seen on the day can differ, most of all for payrolls).
 */
export function printFor(ind: Indicator, time: number, obs: Obs[]): Print {
  const none: Print = { value: null, previous: null, dir: null };
  const s = ind.series;
  if (!s || !obs.length) return none;
  if (s.how === "level" && s.lag === 0) {
    // a daily policy rate: the day after the decision against the day before it
    const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
    const before = [...obs].reverse().find((o) => o.date < day(time));
    const after = obs.find((o) => o.date > day(time));
    if (!before || !after) return { value: null, previous: before?.value ?? null, dir: null };
    return { value: after.value, previous: before.value, dir: after.value > before.value ? "up" : after.value < before.value ? "down" : "flat" };
  }
  if (time >= DISRUPTED[0] && time < DISRUPTED[1]) return none;
  const d = new Date(time * 1000);
  const period = (back: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1)).toISOString().slice(0, 10);
  const at = (back: number) => obs.find((o) => o.date === period(back))?.value ?? null;
  const read = (back: number): number | null => {
    const cur = at(back), prev = at(back + 1);
    if (cur == null) return null;
    if (s.how === "level") return cur * (s.scale ?? 1);
    if (prev == null) return null;
    return s.how === "mom" ? (cur / prev - 1) * 100 : (cur - prev) * (s.scale ?? 1);
  };
  const value = read(s.lag), previous = read(s.lag + 1);
  if (value == null) return { value: null, previous, dir: null };
  const eps = s.how === "mom" ? 0.005 : 1e-9;
  return { value, previous, dir: previous == null ? null : value > previous + eps ? "up" : value < previous - eps ? "down" : "flat" };
}

// ---- reactions --------------------------------------------------------------------------------------------
export interface Bar { time: number; open: number; high: number; low: number; close: number }
export type Moves = Partial<Record<Win, number>>;      // % change from the price at the release
/**
 * How far price went after `time`, from bars of `sec` seconds. Only measured when a bar starts exactly at the
 * release (so nothing from before it leaks in) and the bar ending each window exists.
 */
export function reaction(bars: Bar[], sec: number, time: number): Moves | null {
  if (time % sec !== 0) return null;
  let lo = 0, hi = bars.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (bars[mid].time < time) lo = mid + 1; else hi = mid; }
  const entry = bars[lo];
  if (!entry || entry.time !== time || !(entry.open > 0)) return null;
  const out: Moves = {};
  for (const w of WINDOWS) {
    if ((w * 60) % sec !== 0) continue;
    const end = time + w * 60 - sec;
    for (let i = lo; i < bars.length && bars[i].time <= end; i++) if (bars[i].time === end) out[w] = (bars[i].close / entry.open - 1) * 100;
  }
  return Object.keys(out).length ? out : null;
}

export interface Stat { n: number; avg: number; medianAbs: number; upPct: number }
export function stat(values: number[]): Stat | null {
  const v = values.filter((x) => Number.isFinite(x));
  if (!v.length) return null;
  const abs = v.map(Math.abs).sort((a, b) => a - b), mid = abs.length >> 1;
  return { n: v.length, avg: v.reduce((s, x) => s + x, 0) / v.length, medianAbs: abs.length % 2 ? abs[mid] : (abs[mid - 1] + abs[mid]) / 2, upPct: (v.filter((x) => x > 0).length / v.length) * 100 };
}
export interface Past { time: number; value: number | null; previous: number | null; dir: Print["dir"]; moves: Partial<Record<Asset, Moves>> }
export type Split = "all" | "up" | "down" | "flat";
/** For one indicator and asset: the typical move at each window, overall and by what the print did. */
export function summarize(past: Past[], asset: Asset): Record<Split, Partial<Record<Win, Stat>>> {
  const out: Record<Split, Partial<Record<Win, Stat>>> = { all: {}, up: {}, down: {}, flat: {} };
  for (const split of ["all", "up", "down", "flat"] as Split[]) {
    const rows = past.filter((p) => p.moves[asset] && (split === "all" || p.dir === split));
    for (const w of WINDOWS) { const s = stat(rows.map((p) => p.moves[asset]![w]).filter((x): x is number => x != null)); if (s) out[split][w] = s; }
  }
  return out;
}
