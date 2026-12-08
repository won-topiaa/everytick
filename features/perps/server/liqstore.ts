/**
 * The liquidation map through time: one map a market every five minutes, and the closes taken as liquidations
 * (features/perps/model/liqmap.ts). A file of its own (LIQ_DB, else DATA_DIR/liqmap.sqlite): about 5 MB a day
 * whole, thinned to one map an hour after thirty days.
 */
import "server-only";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ROLE } from "@/lib/server/role";
import { tuneSqlite } from "@/lib/server/sqlite-tuning";
import { thinned, type Forced, type LiqMap } from "@/features/perps/model/liqmap";

let cached: DatabaseSync | null = null, cachedPath = "", cachedReadOnly = false;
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

function openDb(readOnly: boolean): DatabaseSync | null {
  const file = process.env.LIQ_DB || path.join(process.env.DATA_DIR || path.join(process.cwd(), "data"), "liqmap.sqlite");
  if (cached && cachedPath === file && (readOnly || !cachedReadOnly)) return cached;
  if (cached && cachedPath === file && !readOnly && cachedReadOnly) {
    try { cached.close(); } catch { /* ignore */ }
    cached = null;
  }
  if (readOnly) {
    if (!existsSync(file)) return null;
    try {
      const d = new DatabaseSync(file, { readOnly: true });
      tuneSqlite(d, { readOnly: true, cacheKb: 32000, mmapMb: 64 });
      cached = d; cachedPath = file; cachedReadOnly = true;
      return d;
    } catch {
      return null;
    }
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const d = new DatabaseSync(file);
  tuneSqlite(d, { cacheKb: 32000, mmapMb: 64 });
  d.exec(`
    CREATE TABLE IF NOT EXISTS snap (symbol TEXT NOT NULL, time INTEGER NOT NULL, mark REAL NOT NULL, body TEXT NOT NULL, PRIMARY KEY (symbol, time)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS forced (time INTEGER NOT NULL, venue TEXT NOT NULL, symbol TEXT NOT NULL, side TEXT NOT NULL, notional REAL NOT NULL, liq REAL NOT NULL, mark REAL NOT NULL, trader TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS forced_symbol_time ON forced (symbol, time);
    CREATE INDEX IF NOT EXISTS forced_time ON forced (time);
  `);
  cached = d; cachedPath = file; cachedReadOnly = false;
  return d;
}
function db() { return openDb(false)!; }
function dbRead() { return openDb(ROLE === "web"); }
const toMap = (r: { symbol: string; time: number; mark: number; body: string }): LiqMap => ({ symbol: r.symbol, time: r.time, mark: r.mark, ...(JSON.parse(r.body) as Pick<LiqMap, "venues" | "cells">) });

export function putMaps(maps: LiqMap[]) {
  if (!maps.length) return;
  const d = db(), put = d.prepare("INSERT OR REPLACE INTO snap (symbol, time, mark, body) VALUES (?, ?, ?, ?)");
  d.exec("BEGIN");
  try { for (const m of maps) put.run(m.symbol, m.time, m.mark, JSON.stringify({ venues: m.venues, cells: m.cells })); d.exec("COMMIT"); readCache.clear(); } catch (e) { d.exec("ROLLBACK"); throw e; }
}
export function putForced(rows: Forced[]) {
  if (!rows.length) return;
  const d = db(), put = d.prepare("INSERT INTO forced (time, venue, symbol, side, notional, liq, mark, trader) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  d.exec("BEGIN");
  try { for (const f of rows) put.run(f.time, f.venue, f.symbol, f.side, f.notional, f.liq, f.mark, f.trader); d.exec("COMMIT"); readCache.clear(); } catch (e) { d.exec("ROLLBACK"); throw e; }
}
/** the map held at or just before `at` (seconds) */
export function mapAt(symbol: string, at: number): LiqMap | null {
  const d = dbRead();
  if (!d) return null;
  const r = d.prepare("SELECT symbol, time, mark, body FROM snap WHERE symbol = ? AND time <= ? ORDER BY time DESC LIMIT 1").get(symbol, Math.floor(at)) as { symbol: string; time: number; mark: number; body: string } | undefined;
  return r ? toMap(r) : null;
}
/** maps between two times, ascending, at most `max` of them evenly taken */
export function mapsBetween(symbol: string, from: number, to: number, max = 400): LiqMap[] {
  const f = Math.floor(from), t = Math.floor(to);
  return cachedRead(`m:${symbol}:${Math.floor(f / 60)}:${Math.floor(t / 60)}:${max}`, 15_000, () => {
    const d = dbRead();
    if (!d) return [];
    const n = Number((d.prepare("SELECT COUNT(*) AS n FROM snap WHERE symbol = ? AND time BETWEEN ? AND ?").get(symbol, f, t) as { n: number }).n) || 0;
    if (!n) return [];
    const every = Math.max(1, Math.ceil(n / max));
    const rows = d.prepare("SELECT symbol, time, mark, body FROM (SELECT symbol, time, mark, body, ROW_NUMBER() OVER (ORDER BY time) AS k FROM snap WHERE symbol = ? AND time BETWEEN ? AND ?) WHERE (k - 1) % ? = 0 ORDER BY time")
      .all(symbol, f, t, every) as { symbol: string; time: number; mark: number; body: string }[];
    return rows.map(toMap);
  });
}
export function forcedBetween(symbol: string | null, from: number, to: number, limit = 200): Forced[] {
  const f = Math.floor(from), t = Math.floor(to);
  return cachedRead(`f:${symbol || "*"}:${Math.floor(f / 60)}:${Math.floor(t / 60)}:${limit}`, 10_000, () => {
    const d = dbRead();
    if (!d) return [];
    const rows = symbol
      ? d.prepare("SELECT time, venue, symbol, side, notional, liq, mark, trader FROM forced WHERE symbol = ? AND time BETWEEN ? AND ? ORDER BY time DESC LIMIT ?").all(symbol, f, t, limit)
      : d.prepare("SELECT time, venue, symbol, side, notional, liq, mark, trader FROM forced WHERE time BETWEEN ? AND ? ORDER BY time DESC LIMIT ?").all(f, t, limit);
    return rows as unknown as Forced[];
  });
}
/** how far back a market's history goes, and how many maps it holds */
export function held(symbol: string): { from: number | null; maps: number } {
  return cachedRead(`h:${symbol}`, 30_000, () => {
    const d = dbRead();
    if (!d) return { from: null, maps: 0 };
    const r = d.prepare("SELECT MIN(time) AS a, COUNT(*) AS n FROM snap WHERE symbol = ?").get(symbol) as { a: number | null; n: number };
    return { from: r?.a ?? null, maps: Number(r?.n) || 0 };
  });
}
/** once a day: past thirty days, one map an hour is kept */
export function thinHistory(now: number) {
  const d = db();
  const symbols = (d.prepare("SELECT DISTINCT symbol FROM snap").all() as { symbol: string }[]).map((r) => r.symbol);
  const del = d.prepare("DELETE FROM snap WHERE symbol = ? AND time = ?");
  let dropped = 0;
  for (const s of symbols) {
    const times = (d.prepare("SELECT time FROM snap WHERE symbol = ? AND time < ? ORDER BY time").all(s, now - 30 * 86_400) as { time: number }[]).map((r) => r.time);
    const drop = thinned(times, now);
    if (!drop.length) continue;
    d.exec("BEGIN");
    try { for (const t of drop) del.run(s, t); d.exec("COMMIT"); dropped += drop.length; } catch { d.exec("ROLLBACK"); }
  }
  return dropped;
}
