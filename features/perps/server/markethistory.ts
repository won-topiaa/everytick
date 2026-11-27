/**
 * What a market was, through time. Phoenix publishes the present only (mark, oracle, funding, open interest), and
 * so do the other venues: a question like "was funding negative for a week before that move" has no answer unless
 * someone was writing it down. So we do, from the day this runs:
 *
 *   tick   every five minutes, every Phoenix market: mark, oracle, funding, open interest, 24h volume
 *   venue  every hour, every venue's quote for a market: mark, funding or borrow, open interest, 24h volume
 *
 * One file (MARKET_HISTORY_DB, else DATA_DIR/markethistory.sqlite), about 3 MB a day. The web process writes ticks
 * (it holds the live markets), the worker writes venues (it reads them); the file is opened by both.
 */
import "server-only";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tuneSqlite } from "@/lib/server/sqlite-tuning";

export interface Tick { symbol: string; time: number; mark: number | null; oracle: number | null; funding: number | null; oi: number | null; volume: number | null }
export interface VenueTick { venue: string; symbol: string; time: number; mark: number | null; fundingYear: number | null; borrowLong: number | null; borrowShort: number | null; oiUsd: number | null; vol24h: number | null }

let cached: DatabaseSync | null = null, cachedPath = "";
const readCache = new Map<string, { at: number; value: unknown }>();
function cachedRead<T>(key: string, ttlMs: number, compute: () => T): T {
  const now = Date.now();
  const hit = readCache.get(key);
  if (hit && now - hit.at < ttlMs) return hit.value as T;
  const value = compute();
  if (readCache.size > 64) readCache.clear();
  readCache.set(key, { at: now, value });
  return value;
}

function db() {
  const file = process.env.MARKET_HISTORY_DB || path.join(process.env.DATA_DIR || path.join(process.cwd(), "data"), "markethistory.sqlite");
  if (cached && cachedPath === file) return cached;
  mkdirSync(path.dirname(file), { recursive: true });
  const d = new DatabaseSync(file);
  tuneSqlite(d, { cacheKb: 16000, mmapMb: 32 });
  d.exec(`
    CREATE TABLE IF NOT EXISTS tick (symbol TEXT NOT NULL, time INTEGER NOT NULL, mark REAL, oracle REAL, funding REAL, oi REAL, volume REAL, PRIMARY KEY (symbol, time)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS venue (venue TEXT NOT NULL, symbol TEXT NOT NULL, time INTEGER NOT NULL, mark REAL, funding_year REAL, borrow_long REAL, borrow_short REAL, oi_usd REAL, vol24h REAL, PRIMARY KEY (symbol, venue, time)) WITHOUT ROWID;
  `);
  cached = d; cachedPath = file;
  return d;
}
const n = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function putTicks(rows: Tick[]) {
  if (!rows.length) return;
  const d = db(), put = d.prepare("INSERT OR REPLACE INTO tick (symbol, time, mark, oracle, funding, oi, volume) VALUES (?, ?, ?, ?, ?, ?, ?)");
  d.exec("BEGIN");
  try { for (const r of rows) put.run(r.symbol, r.time, n(r.mark), n(r.oracle), n(r.funding), n(r.oi), n(r.volume)); d.exec("COMMIT"); readCache.clear(); } catch (e) { d.exec("ROLLBACK"); throw e; }
}
export function putVenueTicks(rows: VenueTick[]) {
  if (!rows.length) return;
  const d = db(), put = d.prepare("INSERT OR REPLACE INTO venue (venue, symbol, time, mark, funding_year, borrow_long, borrow_short, oi_usd, vol24h) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  d.exec("BEGIN");
  try { for (const r of rows) put.run(r.venue, r.symbol, r.time, n(r.mark), n(r.fundingYear), n(r.borrowLong), n(r.borrowShort), n(r.oiUsd), n(r.vol24h)); d.exec("COMMIT"); readCache.clear(); } catch (e) { d.exec("ROLLBACK"); throw e; }
}
/** a market's ticks between two times, ascending, at most `max` evenly taken */
export function ticksBetween(symbol: string, from: number, to: number, max = 600): Tick[] {
  const f = Math.floor(from), t = Math.floor(to);
  return cachedRead(`t:${symbol}:${Math.floor(f / 60)}:${Math.floor(t / 60)}:${max}`, 15_000, () => {
    const d = db();
    const count = Number((d.prepare("SELECT COUNT(*) AS c FROM tick WHERE symbol = ? AND time BETWEEN ? AND ?").get(symbol, f, t) as { c: number }).c) || 0;
    if (!count) return [];
    const every = Math.max(1, Math.ceil(count / max));
    return d.prepare("SELECT symbol, time, mark, oracle, funding, oi, volume FROM (SELECT *, ROW_NUMBER() OVER (ORDER BY time) AS k FROM tick WHERE symbol = ? AND time BETWEEN ? AND ?) WHERE (k - 1) % ? = 0 ORDER BY time")
      .all(symbol, f, t, every) as unknown as Tick[];
  });
}
export function tickAt(symbol: string, at: number): Tick | null {
  return (db().prepare("SELECT symbol, time, mark, oracle, funding, oi, volume FROM tick WHERE symbol = ? AND time <= ? ORDER BY time DESC LIMIT 1").get(symbol, Math.floor(at)) as unknown as Tick | undefined) || null;
}
export function venueTicksBetween(symbol: string, from: number, to: number, limit = 2000): VenueTick[] {
  const f = Math.floor(from), t = Math.floor(to);
  return cachedRead(`v:${symbol}:${Math.floor(f / 300)}:${Math.floor(t / 300)}:${limit}`, 30_000, () =>
    (db().prepare("SELECT venue, symbol, time, mark, funding_year AS fundingYear, borrow_long AS borrowLong, borrow_short AS borrowShort, oi_usd AS oiUsd, vol24h FROM venue WHERE symbol = ? AND time BETWEEN ? AND ? ORDER BY time LIMIT ?")
      .all(symbol, f, t, limit)) as unknown as VenueTick[],
  );
}
export function historySpan(symbol: string): { from: number | null; ticks: number } {
  return cachedRead(`s:${symbol}`, 30_000, () => {
    const r = db().prepare("SELECT MIN(time) AS a, COUNT(*) AS c FROM tick WHERE symbol = ?").get(symbol) as { a: number | null; c: number };
    return { from: r?.a ?? null, ticks: Number(r?.c) || 0 };
  });
}

const G = globalThis as { __etTickLog?: boolean; __etVenueLog?: boolean };
const ON = process.env.MARKET_HISTORY !== "off";
/** the web process: every five minutes, on the five minutes, what each market shows */
export function startTickLog(list: () => { symbol: string; mark: number | null; oracle: number | null; funding: number | null; openInterest: number | null; volume: number | null }[]) {
  if (G.__etTickLog || !ON) return;
  G.__etTickLog = true;
  let last = 0;
  setInterval(() => {
    const slot = Math.floor(Date.now() / 300_000) * 300;
    if (slot <= last) return;
    const rows = list().filter((m) => m.mark != null && m.mark > 0).map((m) => ({ symbol: m.symbol, time: slot, mark: m.mark, oracle: m.oracle, funding: m.funding, oi: m.openInterest, volume: m.volume }));
    // a start with half the markets not yet priced is not a reading
    if (rows.length < 20) return;
    setImmediate(() => { try { putTicks(rows); last = slot; } catch { /* the next slot */ } });
  }, 20_000).unref?.();
}
/** the worker: every hour, what each venue quotes */
export function startVenueLog(read: () => Promise<{ rows: { symbol: string; quotes: { venue: string; mark: number | null; fundingYear: number | null; borrowYear?: { long: number; short: number } | null; oiUsd: number | null; vol24h: number | null }[] }[] }>) {
  if (G.__etVenueLog || !ON) return;
  G.__etVenueLog = true;
  let last = 0;
  const tick = async () => {
    const slot = Math.floor(Date.now() / 3_600_000) * 3600;
    if (slot <= last) return;
    try {
      const board = await read();
      const rows = board.rows.flatMap((r) => r.quotes.map((q) => ({ venue: q.venue, symbol: r.symbol, time: slot, mark: q.mark, fundingYear: q.fundingYear, borrowLong: q.borrowYear?.long ?? null, borrowShort: q.borrowYear?.short ?? null, oiUsd: q.oiUsd, vol24h: q.vol24h })));
      if (rows.length) { putVenueTicks(rows); last = slot; }
    } catch { /* five minutes on */ }
  };
  setTimeout(() => void tick(), 90_000).unref?.();
  setInterval(() => void tick(), 300_000).unref?.();
}
