/**
 * Ask: a period the user sets themselves (start and end typed in the Ask box). Checked the same way in the browser,
 * before sending, and on the server, which never trusts the browser's check. The candle interval is chosen here so
 * the period fits the studies' limit (RANGE_MAX_BARS): the chart's own interval when it fits, a longer one when the
 * period is long, a shorter one when it is too short to read; never the latest candles in its place.
 */

/** the most candles a question's period may hold (more than any chart shows across one screen) */
export const RANGE_MAX_BARS = 2000;
/** a period is read on at least this many candles where a short enough interval exists */
export const RANGE_MIN_BARS = 20;
/** the candle intervals our token candles come in (app/api/tokens/[mint]/candles), shortest first */
export const PERIOD_INTERVALS = [60, 300, 900, 3600, 14_400, 86_400];
/** nothing on Everytick trades before this (2020-09-13) */
export const PERIOD_EARLIEST = 1_600_000_000;

export type PeriodError = "empty" | "order" | "future" | "early" | "long" | "short";
export interface UserPeriod { from: number; to: number }

/** what is wrong with a period the user set, or null; whole seconds since 1970 */
export function periodError(p: { from?: unknown; to?: unknown } | null | undefined, nowSec: number): PeriodError | null {
  if (!p || p.from == null || p.to == null || p.from === "" || p.to === "") return "empty";
  if (!Number.isSafeInteger(p.from) || !Number.isSafeInteger(p.to)) return "empty";
  const from = p.from as number, to = p.to as number;
  if (from < PERIOD_EARLIEST) return "early";
  if (to > nowSec + 60) return "future";
  if (to <= from) return "order";
  if (to - from < 2 * PERIOD_INTERVALS[0]) return "short";
  if ((to - from) / PERIOD_INTERVALS[PERIOD_INTERVALS.length - 1] + 1 > RANGE_MAX_BARS) return "long";
  return null;
}

/**
 * The interval to read a period on: the chart's when the period holds RANGE_MIN_BARS..RANGE_MAX_BARS of its candles;
 * else the shortest longer one that fits RANGE_MAX_BARS, or the longest shorter one that gives RANGE_MIN_BARS (the
 * shortest when none does). Null when no interval fits.
 */
export function periodInterval(p: UserPeriod, chartInterval: number): number | null {
  const span = p.to - p.from;
  const bars = (iv: number) => span / iv + 1;
  const ivs = PERIOD_INTERVALS;
  const chart = ivs.includes(chartInterval) ? chartInterval : ivs.find((iv) => iv >= chartInterval) ?? ivs[ivs.length - 1];
  if (bars(chart) > RANGE_MAX_BARS) return ivs.find((iv) => iv > chart && bars(iv) <= RANGE_MAX_BARS) ?? null;
  if (bars(chart) >= RANGE_MIN_BARS) return chart;
  const shorter = ivs.filter((iv) => iv < chart);
  for (let i = shorter.length - 1; i >= 0; i--) if (bars(shorter[i]) >= RANGE_MIN_BARS) return shorter[i];
  return shorter[0] ?? chart;
}

/** the zone the Ask box reads and writes times in: KST for a Korean browser (no daylight saving), UTC otherwise */
export const periodZone = (ko: boolean) => (ko ? { name: "KST", offset: 9 * 3600 } : { name: "UTC", offset: 0 });

/** "YYYY-MM-DDTHH:mm" (a datetime-local input) read in a zone `offset` seconds ahead of UTC; null when malformed */
export function parseLocal(v: string, offset: number): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v || "");
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const ms = Date.UTC(y, mo - 1, d, h, mi);
  const back = new Date(ms);
  if (back.getUTCDate() !== d || back.getUTCMonth() !== mo - 1) return null;
  return ms / 1000 - offset;
}

/** seconds since 1970 as a datetime-local value in the zone */
export function formatLocal(sec: number, offset: number): string {
  return new Date((sec + offset) * 1000).toISOString().slice(0, 16);
}

/** a period for reading: "2026-12-01 09:00 – 12-03 18:00 KST" */
export function periodLabel(p: UserPeriod, zone: { name: string; offset: number }): string {
  const a = formatLocal(p.from, zone.offset).replace("T", " "), b = formatLocal(p.to, zone.offset).replace("T", " ");
  return a + " – " + (a.slice(0, 4) === b.slice(0, 4) ? b.slice(5) : b) + " " + zone.name;
}
