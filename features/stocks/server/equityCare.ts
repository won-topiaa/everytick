import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { SECTORS } from "../../markets/model/sectors.ts";
import type { EquityPage } from "../model/archiveGap.ts";
import { archive } from "./equityArchive.ts";
import { EquityCareDb, careFrames, deskSymbols } from "./equityCareDb.ts";
import { inspectEquity, inspectRetries, type PageReader } from "./equityInspection.ts";

import { compositeDay, type DayReference } from "../model/references.ts";

const directory = process.env.DATA_DIR || "/opt/everytick-terminal/data";
const filename = path.join(directory,"equity-care.sqlite");
const epoch = () => Math.floor(Date.now()/1000);
let reader: EquityCareDb | undefined;
let retryReaderAt = 0;
function readStore() {
  if (reader || Date.now()<retryReaderAt) return reader;
  try { reader = new EquityCareDb(filename,true); }
  catch { retryReaderAt = Date.now()+5000; }
  return reader;
}

export function savedPage(page: EquityPage, end: number) {
  try { return readStore()?.overlay(page,end) ?? page; } catch { return page; }
}
export function savedSnapshot(symbol: string, interval: number, before: number) {
  try { return readStore()?.snapshot(symbol,interval,before,epoch()) ?? null; } catch { return null; }
}
export function equityCareHealth() {
  try { return readStore()?.health(epoch()) ?? { status: "unavailable" }; }
  catch { return { status: "unavailable" }; }
}

async function symbols() {
  const tickers = [...deskSymbols,...Object.values(SECTORS).flat()];
  try {
    const file = JSON.parse(await readFile(path.join(directory,"stock-catalog.json"),"utf8"));
    for (const row of file.rows) if (typeof row.ticker==="string" && /^[A-Z0-9][A-Z0-9.-]{0,18}$/.test(row.ticker)) tickers.push(row.ticker);
  } catch { /* the stock catalog is populated independently and is read again */ }
  return [...new Set(tickers)];
}

const runtime = globalThis as { __equityCareStarted?: boolean };
export function startEquityCare() {
  if (runtime.__equityCareStarted) return;
  runtime.__equityCareStarted = true;
  let store: EquityCareDb | undefined, refresh = 0, turn = 0, frame = 0, consecutiveErrors = 0;
  const later = (delay: number) => setTimeout(run,delay).unref();
  async function run() {
    let delay = 2000;
    try {
      if (!store) { mkdirSync(directory,{recursive:true}); store = new EquityCareDb(filename); }
      const now = epoch();
      store.beat(now);
      if (now>=refresh) { store.register(await symbols(),now); refresh = now+300; }
      // Give retries and desk charts a turn even on a cold start with thousands of overdue first checks.
      const lanes = ["recent","history","desk","failed","recent","history","retry"] as const;
      const lane = lanes[turn++ % lanes.length];
      const recent = () => store!.recentFrame(careFrames[frame++ % careFrames.length],now);
      let job;
      switch (lane) {
        case "recent": job = recent(); break;
        case "history": job = store.next("history",now); break;
        case "desk": job = store.desk(now); break;
        case "failed": job = store.failed(now); break;
        case "retry": job = store.retry(now); break;
      }
      job ??= recent() ?? store.next("recent",now) ?? store.next("history",now) ?? store.retry(now);
      if (job) {
        try {
          const read: PageReader = (symbol,sec,before) => {
            const q = new URLSearchParams({symbol,interval:String(sec)});
            if (before) q.set("before",String(before));
            return archive(q,4500);
          };
          const inspected = job.lane.startsWith("retry:")
            ? await inspectRetries(store.retryNeighbors(job,now),read)
            : await inspectEquity(job,now,read);
          store.commit(job,inspected,epoch());
          consecutiveErrors=0;
        } catch {
          store.fail(job,epoch());
          delay = Math.min(45_000,2000 * 2**Math.min(++consecutiveErrors,5));
        }
      } else delay = 10000;
    } catch (err) {
      console.error("[equity-care]", err instanceof Error ? err.message : "maintenance failed");
      delay = 15000;
    } finally { later(delay); }
  }
  later(2500);
}

let dayAt=0;
const days=new Map<string,DayReference>();
export function savedCompositeDays() {
  if(Date.now()-dayAt<60_000) return days;
  dayAt=Date.now(); days.clear();
  try {
    const records=readStore()?.db.prepare("SELECT page FROM snapshots WHERE sec=300 AND head>=? LIMIT 512").all(epoch()-900) ?? [];
    for(const record of records) {
      const ref=compositeDay(JSON.parse(String(record.page)),dayAt);
      if(ref) days.set(ref.symbol,ref);
    }
  } catch { /* the archive process and share catalog start independently */ }
  return days;
}
