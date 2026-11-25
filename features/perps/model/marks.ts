/**
 * The market list, kept fresh cheaply. A market's row is mostly what does not move (name, logo, fees, leverage,
 * hours: 670 bytes of it) around eight numbers that do. The terminal asked for all of it every five seconds:
 * 73 kB of JSON, 20 kB over the wire, on every screen (measured 18 Nov 2026). Now the whole list is read once and
 * again every minute, and in between only the numbers are: one short row a market, about a tenth of the bytes.
 *
 * Numbers are sent at the precision the screen shows, so jitter nobody can see is not a change; and a merge that
 * changes nothing hands back the very same list, and a market that did not move the very same row, so a screen
 * that holds them does not draw again. Pure.
 */
export const MARK_FIELDS = ["mark", "oracle", "mid", "prev", "change", "volume", "openInterest", "funding"] as const;
type Field = (typeof MARK_FIELDS)[number];
export type MarkRow = [string, ...(number | null)[]];
type Row = { symbol: string } & { [K in Field]: number | null };

const shown = (k: Field, v: number | null | undefined): number | null => {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  if (k === "funding") return +v.toPrecision(4);
  if (k === "change") return +v.toFixed(5);
  if (k === "volume") return Math.round(v);
  // open interest is in the market's own units (17.69 BTC): a whole number would be 2% off, and nothing for a small market
  if (k === "openInterest") return +v.toPrecision(6);
  return v;
};
export function slimOf(rows: Row[]): MarkRow[] {
  return rows.map((r) => [r.symbol, ...MARK_FIELDS.map((k) => shown(k, r[k]))]);
}
/**
 * The list with the numbers put in. `stale`: the numbers name a market the list does not have, or miss one it has
 * (a listing, a delisting): the whole list should be read again.
 */
export function mergeMarks<T extends Row>(rows: T[], marks: MarkRow[]): { rows: T[]; stale: boolean } {
  const by = new Map(marks.map((m) => [m[0], m]));
  let changed = false, missing = 0;
  const out = rows.map((r) => {
    const m = by.get(r.symbol);
    if (!m) { missing += 1; return r; }
    let next: T | null = null;
    MARK_FIELDS.forEach((k, i) => {
      const v = m[i + 1] as number | null;
      if (v === shown(k, r[k])) return;
      (next ||= { ...r })[k] = v as T[Field];
    });
    if (next) changed = true;
    return next || r;
  });
  return { rows: changed ? out : rows, stale: missing > 0 || marks.some((m) => !rows.some((r) => r.symbol === m[0])) };
}
