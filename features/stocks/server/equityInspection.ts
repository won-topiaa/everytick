import { archiveGap, completeRows, finer, type EquityPage } from "../model/archiveGap.ts";
import type { Inspection, Job } from "./equityCareDb.ts";

export type PageReader = (symbol: string, interval: number, before: number) => Promise<EquityPage>;

/** The live head includes unfinished minutes. The caller only aggregates buckets closed at end. */
export async function gapEvidence(symbol: string, step: number, end: number, latest: boolean, read: PageReader) {
  if (!latest) return read(symbol,step,end);
  const head = await read(symbol,step,0);
  // A short live page can start beyond the desired window; the exclusive cursor supplies its predecessor.
  if (head.more && (head.cols.t[0] ?? Infinity)>=end) return read(symbol,step,end);
  return head;
}

/** A recent check also finds the cursor where the historical sweep can continue. Times are Unix seconds. */
export async function inspectEquity(job: Job, now: number, read: PageReader): Promise<Inspection> {
  const { symbol, sec, cursor } = job;
  const page = await read(symbol, sec, cursor);
  const end = Math.floor(Math.min(cursor || now, now) / sec) * sec;
  const gap = archiveGap(page, end);
  const result: Inspection = { page, rows: [], next: page.more ? page.cols.t[0] || 0 : 0,
    outcome: page.cols.t.length ? "native" : "no-observations", retryEnds: [] };
  const retry = job.lane.startsWith("retry:");
  if (!gap || (retry && page.cols.t.includes(end-sec))) return result;
  const stop = retry ? end : gap.end;
  const start = retry ? stop-sec : gap.start;
  const liveTail = !cursor && stop===end;
  const fine = await gapEvidence(symbol,gap.step,stop,liveTail,read);
  if (fine.series !== page.series || fine.source !== page.source || fine.interval !== gap.step) throw new Error("Mismatched equity evidence");
  const first = fine.cols.t[0];
  // A page beginning mid-bucket has not inspected that bucket. Resume at its right edge.
  const floor = first !== undefined && fine.more ? Math.max(start,Math.ceil(first/sec)*sec) : start;
  result.rows = completeRows(page,fine,stop).filter(row => row[0] >= floor);
  const completed = new Set(result.rows.map(row => row[0]));
  const observed = new Set(fine.cols.t.filter(t => t>=floor && t<stop).map(t => Math.floor(t/sec)*sec));
  result.retryEnds = [...observed].filter(t => !completed.has(t)).map(t => t+sec);
  if (retry && !completed.has(start)) result.retryEnds = [stop];
  result.outcome = result.rows.length ? "verified" : result.retryEnds.length ? "incomplete-source" : "no-observations";
  if (liveTail && !result.rows.length && !result.retryEnds.length && page.cols.t.length && fine.cols.t.length && fine.cols.t[fine.cols.t.length-1]<start) {
    result.outcome = "awaiting-observations";
  }
  result.next = floor > 0 && floor < end ? floor : result.next;
  if (cursor && result.next >= cursor) result.next = 0;
  return result;
}

/** Adjacent retries share native and finer pages; each exact bucket still needs independent evidence. */
export async function inspectRetries(jobs: Job[], read: PageReader): Promise<Inspection> {
  const ordered = [...jobs].sort((a,b) => a.cursor-b.cursor);
  const first = ordered[0], last = ordered[ordered.length-1], sec = first.sec, step = finer[sec];
  const page = await read(first.symbol,sec,last.cursor);
  const native = new Set(page.cols.t);
  const covered = (p: EquityPage, start: number) => !p.more || (p.cols.t[0] ?? Infinity)<=start;
  // Always keep the scheduler's seed. On an archive seam it must be read at its own cursor.
  if (jobs.length>1 && !covered(page,jobs[0].cursor-sec)) return inspectRetries([jobs[0]],read);
  let checked = ordered.filter(j => jobs.length===1 || covered(page,j.cursor-sec));
  const missing = checked.filter(j => !native.has(j.cursor-sec));
  const result: Inspection = { page, rows: [], next: 0, outcome: "native", retryEnds: [], checked };
  if (!missing.length) return result;
  const stop = missing[missing.length-1].cursor;
  const fine = await read(first.symbol,step,stop);
  if (fine.series!==page.series || fine.source!==page.source || fine.interval!==step) throw new Error("Mismatched equity evidence");
  if (jobs.length>1 && !native.has(jobs[0].cursor-sec) && !covered(fine,jobs[0].cursor-sec)) return inspectRetries([jobs[0]],read);
  checked = checked.filter(j => jobs.length===1 || native.has(j.cursor-sec) || covered(fine,j.cursor-sec));
  const targets = new Set(checked.map(j=>j.cursor-sec));
  result.rows = completeRows(page,fine,stop).filter(row=>targets.has(row[0]));
  const verified = new Set(result.rows.map(row=>row[0]));
  result.checked = checked;
  result.retryEnds = checked.filter(j=>!native.has(j.cursor-sec) && !verified.has(j.cursor-sec)).map(j=>j.cursor);
  result.outcome = result.retryEnds.length ? "incomplete-source" : "verified";
  return result;
}
