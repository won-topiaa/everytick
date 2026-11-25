const fields = ["t", "o", "h", "l", "c", "v", "n"] as const;
type Field = typeof fields[number];
export type Row = [number, number, number, number, number, number, number];
export type EquityPage = {
  series: string; source: string; interval: number; first: number | null; last: number | null;
  more: boolean; cols: Record<Field, number[]>;
};

export const finer: Readonly<Record<number, number>> = { 300: 60, 900: 60, 3600: 60, 14400: 60, 86400: 3600 };

/** Latest gap on this page, including the seam with the page the trader came from. */
export function archiveGap(page: EquityPage, until: number) {
  const step = finer[page.interval];
  if (!step) return null;
  let end = Math.floor(until / page.interval) * page.interval;
  const times = page.cols.t;
  for (let i = times.length - 1; i >= 0; i--) {
    if (times[i] >= end) continue;
    if (end - times[i] > page.interval) return { step, end, start: times[i] + page.interval };
    end = times[i];
  }
  return times.length ? null : { step, end, start: 0 };
}

function compatibleFine(page: EquityPage, fine: EquityPage) {
  const c = fine.cols, t = c.t, step = fine.interval;
  return fine.series === page.series && fine.source === page.source && finer[page.interval] === step &&
    fields.every(k => Array.isArray(c[k]) && c[k].length === t.length) &&
    t.every((time,i) => Number.isSafeInteger(time) && time % step === 0 && (!i || time > t[i-1]));
}

/** A native candle wins. A missing candle needs every constituent observation in the same Ticking series. */
export function completeRows(page: EquityPage, fine: EquityPage, end: number): Row[] {
  const sec = page.interval, step = fine.interval, c = fine.cols, t = c.t;
  if (!compatibleFine(page, fine)) return [];
  const present = new Set(page.cols.t);
  const added: Row[] = [];
  const needed = sec / step;
  for (let i = 0; i + needed <= t.length; i++) {
    const start = t[i];
    if (start % sec || start + sec > end || present.has(start)) continue;
    let high = -Infinity, low = Infinity, volume = 0, count = 0;
    let n = 0;
    for (; n < needed; n++) {
      const j = i + n;
      if (t[j] !== start + n * step || ![c.o[j],c.h[j],c.l[j],c.c[j]].every(Number.isFinite) ||
          !(c.l[j] > 0 && c.l[j] <= Math.min(c.o[j], c.c[j]) && Math.max(c.o[j], c.c[j]) <= c.h[j]) ||
          !(Number.isFinite(c.v[j]) && c.v[j] >= 0 && Number.isSafeInteger(c.n[j]) && c.n[j] >= 0)) break;
      high = Math.max(high, c.h[j]); low = Math.min(low, c.l[j]); volume += c.v[j]; count += c.n[j];
    }
    if (n === needed && Number.isFinite(volume) && Number.isSafeInteger(count)) added.push([start,c.o[i],high,low,c.c[i + needed - 1],volume,count]);
    i += Math.max(0, n - 1);
  }
  return added;
}

/** Combine verified rows with a native page in timestamp order under the archive cursor contract. */
export function mergeArchive(page: EquityPage, added: Row[], floor = -Infinity, older = false): EquityPage {
  const truncated = page.cols.t.length > 0 && page.cols.t[0] < floor;
  if (!added.length && !truncated) return page;
  const nativeTimes = new Set(page.cols.t);
  const rows = page.cols.t.flatMap((time, i) => time < floor ? [] : [fields.map(k => page.cols[k][i]) as Row]);
  const merged = [...rows, ...added.filter(row => row[0] >= floor && !nativeTimes.has(row[0]))].sort((a,b) => a[0]-b[0]);
  if (!merged.length) return page;
  const kept = merged.slice(-600);
  const cols = Object.fromEntries(fields.map((k,j) => [k,kept.map(row => row[j])])) as EquityPage["cols"];
  return { ...page, cols, first: Math.min(page.first ?? cols.t[0], cols.t[0]),
    last: Math.max(page.last ?? 0, cols.t[cols.t.length-1]),
    more: page.more || truncated || merged.length > kept.length || (older && !page.cols.t.length) };
}

export function restoreArchive(page: EquityPage, fine: EquityPage, end: number): EquityPage {
  if (!compatibleFine(page, fine) || !fine.cols.t.length) return page;
  const sec = page.interval, t = fine.cols.t;
  const added = completeRows(page, fine, end);
  const checkedFrom = Math.ceil(t[0] / sec) * sec;
  // Do not leave an unexamined hole inside a returned page. Keep the right side and let
  // its oldest timestamp become the next cursor. A real closed session needs no invented bars.
  let floor = -Infinity;
  if (fine.more) {
    let next = end;
    for (let i = page.cols.t.length - 1; i >= 0; i--) {
      const native = page.cols.t[i];
      if (native >= next) continue;
      if (next - native > sec && native + sec < checkedFrom) {
        floor = Math.min(next, checkedFrom);
        break;
      }
      next = native;
    }
  }
  return mergeArchive(page, added, floor, fine.more);
}
