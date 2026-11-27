import { DatabaseSync } from "node:sqlite";
import { tuneSqlite } from "../../../lib/server/sqlite-tuning.ts";
import { finer, mergeArchive, type EquityPage, type Row } from "../model/archiveGap.ts";

export type Job = { symbol: string; sec: number; lane: string; cursor: number; attempts: number };
export type Inspection = { page: EquityPage; rows: Row[]; next: number; outcome: string; retryEnds: number[]; checked?: Job[] };
const key = "symbol=? AND sec=? AND lane=?";
export const careFrames = [300, 60, 900, 3600, 14400, 86400];
export const deskSymbols = ["NVDA","TSLA","SPY","AAPL"];
const columns = ["t","o","h","l","c","v","n"] as const;
const readRow = (r: Record<string,unknown>): Row => columns.map(k => Number(r[k])) as Row;

/** Worker owns writes. Jobs and candles commit together, so a crash retries the same page. */
export class EquityCareDb {
  db: DatabaseSync;
  private registered = new Set<string>();
  constructor(file: string, readOnly = false) {
    this.db = new DatabaseSync(file, { readOnly });
    tuneSqlite(this.db, { readOnly, busyTimeoutMs: readOnly ? 100 : 5000, cacheKb: readOnly ? 16000 : 32000, mmapMb: 64 });
    if (readOnly) return;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS repairs (
        series TEXT,source TEXT,sec INTEGER,t INTEGER,o REAL,h REAL,l REAL,c REAL,v REAL,n INTEGER,
        PRIMARY KEY(series,source,sec,t)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS snapshots (series TEXT,sec INTEGER,head INTEGER,asof INTEGER,page TEXT,PRIMARY KEY(series,sec)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS jobs (
        symbol TEXT,sec INTEGER,lane TEXT,cursor INTEGER DEFAULT 0,due INTEGER,attempts INTEGER DEFAULT 0,
        lastRun INTEGER DEFAULT 0,runs INTEGER DEFAULT 0,outcome TEXT DEFAULT 'waiting',PRIMARY KEY(symbol,sec,lane));
      CREATE INDEX IF NOT EXISTS due_jobs ON jobs(lane,due);
      CREATE INDEX IF NOT EXISTS failed_jobs ON jobs(due) WHERE outcome='archive-error';
      CREATE INDEX IF NOT EXISTS frame_jobs ON jobs(lane,sec,due);
      CREATE INDEX IF NOT EXISTS retry_windows ON jobs(symbol,sec,cursor) WHERE lane GLOB 'retry:*';
      CREATE INDEX IF NOT EXISTS retry_due ON jobs(due) WHERE lane GLOB 'retry:*';
      CREATE TABLE IF NOT EXISTS retry_stats(id INTEGER PRIMARY KEY CHECK(id=1), batches INTEGER, windows INTEGER);
      INSERT OR IGNORE INTO retry_stats VALUES(1,0,0);
      CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), heartbeat INTEGER, errors INTEGER DEFAULT 0, lastSuccess INTEGER DEFAULT 0);
      INSERT OR IGNORE INTO state(id,heartbeat) VALUES(1,0);`);
    // Recheck backed-off latest reads once when upgrading the evidence reader. Old history cursors stay in place.
    if (this.db.prepare("PRAGMA user_version").get()?.user_version===0) {
      this.db.exec(`BEGIN IMMEDIATE;
        UPDATE jobs SET due=min(due,unixepoch()) WHERE lane='recent' AND sec>60 AND outcome='archive-error';
        PRAGMA user_version=1; COMMIT;`);
    }
  }
  register(symbols: string[], now: number) {
    const added = [...new Set(symbols)].filter(symbol=>!this.registered.has(symbol));
    if (!added.length) return;
    const put = this.db.prepare("INSERT OR IGNORE INTO jobs (symbol,sec,lane,due) VALUES(?,?,?,?)");
    this.db.exec("BEGIN");
    try {
      for (const sec of careFrames) for (const symbol of added) {
        put.run(symbol,sec,"recent",now);
      }
      this.db.exec("COMMIT");
      for (const symbol of added) this.registered.add(symbol);
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  next(lane: string, now: number): Job | undefined {
    return this.db.prepare("SELECT symbol,sec,lane,cursor,attempts FROM jobs WHERE lane=? AND due<=? ORDER BY due,rowid LIMIT 1").get(lane,now) as Job | undefined;
  }
  recentFrame(sec: number, now: number): Job | undefined {
    return this.db.prepare("SELECT symbol,sec,lane,cursor,attempts FROM jobs WHERE lane='recent' AND sec=? AND due<=? ORDER BY due,rowid LIMIT 1").get(sec,now) as Job | undefined;
  }
  desk(now: number): Job | undefined {
    const slots = deskSymbols.map(()=>"?").join(",");
    return this.db.prepare("SELECT symbol,sec,lane,cursor,attempts FROM jobs WHERE lane='recent' AND symbol IN ("+slots+") AND due<=? ORDER BY due,rowid LIMIT 1").get(...deskSymbols,now) as Job | undefined;
  }
  failed(now: number): Job | undefined {
    return this.db.prepare("SELECT symbol,sec,lane,cursor,attempts FROM jobs WHERE outcome='archive-error' AND due<=? ORDER BY due,rowid LIMIT 1").get(now) as Job | undefined;
  }
  beat(now: number) { this.db.prepare("UPDATE state SET heartbeat=? WHERE id=1").run(now); }
  fail(job: Job, now: number) {
    const delay = Math.min(3600, 15 * 2 ** Math.min(job.attempts,8));
    this.db.prepare("UPDATE jobs SET due=?,attempts=attempts+1,lastRun=?,outcome='archive-error' WHERE "+key)
      .run(now+delay,now,job.symbol,job.sec,job.lane);
    this.db.exec("UPDATE state SET errors=errors+1 WHERE id=1");
  }
  commit(job: Job, inspected: Inspection, now: number) {
    const { page, rows, next, outcome, retryEnds } = inspected;
    const put = this.db.prepare("INSERT INTO repairs VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(series,source,sec,t) DO UPDATE SET o=excluded.o,h=excluded.h,l=excluded.l,c=excluded.c,v=excluded.v,n=excluded.n");
    const get = this.db.prepare("SELECT t,o,h,l,c,v,n FROM repairs WHERE series=? AND source=? AND sec=? AND t=?");
    const enqueue = this.db.prepare("INSERT OR IGNORE INTO jobs(symbol,sec,lane,cursor,due) VALUES(?,?,?,?,?)");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of rows) {
        put.run(page.series,page.source,job.sec,...row);
        const saved = get.get(page.series,page.source,job.sec,row[0]);
        if (!saved || !readRow(saved).every((v,i) => v === row[i])) throw new Error("Equity repair readback mismatch");
      }
      if (job.lane === "recent" && page.cols.t.length) {
        const head = page.cols.t[page.cols.t.length-1];
        this.db.prepare(`INSERT INTO snapshots VALUES(?,?,?,?,?) ON CONFLICT(series,sec) DO UPDATE SET
          head=excluded.head,asof=excluded.asof,page=excluded.page WHERE excluded.head>=snapshots.head`)
          .run(page.series,job.sec,head,now,JSON.stringify(page));
      }
      if (job.lane.startsWith("retry:")) {
        const checked = inspected.checked ?? [job];
        const pending = new Set(retryEnds);
        const remove = this.db.prepare("DELETE FROM jobs WHERE "+key);
        const defer = this.db.prepare("UPDATE jobs SET due=?,attempts=attempts+1,lastRun=?,runs=runs+1,outcome='incomplete-source' WHERE "+key);
        for (const target of checked) {
          if (pending.has(target.cursor)) {
            const wait = Math.min(86400,300 * 2**Math.min(9,target.attempts+1));
            defer.run(now+wait,now,target.symbol,target.sec,target.lane);
          } else remove.run(target.symbol,target.sec,target.lane);
        }
        this.db.prepare("UPDATE retry_stats SET batches=batches+1,windows=windows+? WHERE id=1").run(checked.length);
      } else {
        const recent = job.lane === "recent";
        const delay = recent ? 300 : next ? 15 : 86400;
        this.db.prepare("UPDATE jobs SET cursor=?,due=?,attempts=0,lastRun=?,runs=runs+1,outcome=? WHERE "+key)
          .run(recent ? 0 : next,now+delay,now,outcome,job.symbol,job.sec,job.lane);
        if (recent && job.sec>60 && next) enqueue.run(job.symbol,job.sec,"history",next,now);
        for (const end of retryEnds) enqueue.run(job.symbol,job.sec,"retry:"+end,end,now+300);
      }
      this.db.prepare("UPDATE state SET lastSuccess=? WHERE id=1").run(now);
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  retry(now: number): Job | undefined {
    return this.db.prepare("SELECT symbol,sec,lane,cursor,attempts FROM jobs WHERE lane GLOB 'retry:*' AND due<=? ORDER BY due,rowid LIMIT 1").get(now) as Job | undefined;
  }
  retryNeighbors(seed: Job, now: number): Job[] {
    const step = finer[seed.sec];
    if (!step) return [seed];
    const others = this.db.prepare(`SELECT symbol,sec,lane,cursor,attempts FROM jobs
      WHERE lane GLOB 'retry:*' AND symbol=? AND sec=? AND due<=? AND cursor>? AND cursor<=?
      ORDER BY cursor LIMIT 31`).all(seed.symbol,seed.sec,now,seed.cursor,seed.cursor+600*step-seed.sec) as Job[];
    return [seed,...others];
  }
  overlay(page: EquityPage, end: number): EquityPage {
    const start = page.cols.t[0] ?? Math.max(0,end-page.interval*600);
    const saved = this.db.prepare("SELECT t,o,h,l,c,v,n FROM repairs WHERE series=? AND source=? AND sec=? AND t>=? AND t<? ORDER BY t DESC LIMIT 601")
      .all(page.series,page.source,page.interval,start,end);
    return saved.length ? mergeArchive(page,saved.map(readRow),-Infinity,saved.length>600) : page;
  }
  snapshot(symbol: string, interval: number, before: number, now: number) {
    const row = this.db.prepare("SELECT asof,page FROM snapshots WHERE series=? AND sec=?").get("eq:US:"+symbol,interval);
    if (!row) return null;
    const page = JSON.parse(String(row.page)) as EquityPage;
    const times = page.cols.t;
    if (!times.length || (before && (before<=times[0] || before>times[times.length-1]+interval))) return null;
    const end = before || now;
    const size = before ? times.findIndex(t => t>=before) : -1;
    if (size>=0) for (const col of columns) page.cols[col] = page.cols[col].slice(0,size);
    return { ...this.overlay(page,end), stale: true, snapshotAt: Number(row.asof) };
  }
  health(now: number) {
    const state = this.db.prepare("SELECT heartbeat,lastSuccess,errors FROM state").get()!;
    const counts = this.db.prepare(`SELECT count(DISTINCT symbol) AS symbols,
      sum(CASE WHEN lane='recent' THEN runs ELSE 0 END) AS recentChecks,
      sum(CASE WHEN lane='history' THEN runs ELSE 0 END) AS historyChecks,
      sum(CASE WHEN lane GLOB 'retry:*' THEN 1 ELSE 0 END) AS incompleteWindows,
      sum(CASE WHEN outcome='awaiting-observations' THEN 1 ELSE 0 END) AS awaitingObservations,
      sum(CASE WHEN outcome='archive-error' THEN 1 ELSE 0 END) AS failedJobs FROM jobs`).get();
    const bars = this.db.prepare("SELECT count(*) AS verifiedBars FROM repairs").get();
    const retries = this.db.prepare("SELECT batches AS retryBatches,windows AS retryWindowsChecked FROM retry_stats WHERE id=1").get();
    return { status: !state.heartbeat ? "starting" : now-Number(state.heartbeat)>90 ? "stalled" :
      Number(counts?.failedJobs)>0 && (!state.lastSuccess || now-Number(state.lastSuccess)>120) ? "awaiting-source" :
      !state.lastSuccess ? "starting" : "running", ...state,...counts,...retries,verifiedBars: Number(bars?.verifiedBars ?? 0) };
  }
}
