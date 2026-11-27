/**
 * Our own record of the wallets that have been looked up.
 *
 * Reading a wallet's past costs provider calls (our node keeps only a few hours of transactions), so what has been
 * read once is written down here and never asked for again: a later look reads only what the wallet did since, and
 * the record grows from the first look on. It survives a restart and a release.
 *
 * One small SQLite file beside the Points database, written by the worker process alone. If it cannot be opened
 * the terminal carries on without it (the wallet is read again after a restart); nothing fails because of it.
 * What is kept is public chain data: a transaction's signature, its time, and the trade it was, if it was one.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Trade } from "../model/pnl.ts";

const DEFAULT_DB = "/opt/everytick-terminal/data/wallets.sqlite";
/** raised when the shape of a kept row changes: an older record is dropped and read again from the chain */
export const VERSION = 1;
/** transactions kept per wallet, newest first */
export const RECORD_MAX = 2000;
/** a wallet nobody has looked at for this long is forgotten */
export const FORGET_MS = 90 * 86_400_000;

export interface Row { sig: string; time: number; trade: Trade | null }
export interface WalletRecord { newest: string | null; more: boolean; rows: Row[] }

let cached: DatabaseSync | null = null, cachedPath = "", failedAt = 0, swept = 0;

function open(now: number): DatabaseSync | null {
  const path = process.env.WALLET_DB || DEFAULT_DB;
  if (cached && cachedPath === path) return cached;
  // a file that cannot be opened is not tried on every look
  if (cachedPath === path && now - failedAt < 60_000) return null;
  cachedPath = path;
  try {
    mkdirSync(dirname(path), { recursive: true });
    const database = new DatabaseSync(path);
    database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA busy_timeout = 2000; PRAGMA cache_size = -16000;");
    const version = Number((database.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined)?.user_version) || 0;
    if (version !== VERSION) database.exec(`DROP TABLE IF EXISTS wallet_tx; DROP TABLE IF EXISTS wallet_seen; PRAGMA user_version = ${VERSION};`);
    database.exec(`
      CREATE TABLE IF NOT EXISTS wallet_seen (owner TEXT PRIMARY KEY, newest TEXT, more INTEGER NOT NULL, looked_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS wallet_tx (owner TEXT NOT NULL, sig TEXT NOT NULL, time INTEGER NOT NULL, trade TEXT, PRIMARY KEY (owner, sig)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS wallet_tx_time ON wallet_tx (owner, time);
    `);
    cached = database; failedAt = 0;
    return database;
  } catch (e) {
    cached = null; failedAt = now;
    console.error("[wallet-store] not available, carrying on without it: " + String((e as Error)?.message ?? e).slice(0, 160));
    return null;
  }
}

/** a kept trade, or null for a transaction that was not one; a row that does not read as a trade counts as not one */
export function tradeFrom(text: string | null): Trade | null {
  if (!text) return null;
  try {
    const t = JSON.parse(text) as Trade;
    const ok = t && typeof t.sig === "string" && typeof t.mint === "string" && (t.side === "buy" || t.side === "sell") && Number.isFinite(t.time) && Number.isFinite(t.amount) && typeof t.quote === "string" && Number.isFinite(t.quoteAmount) && (t.usd === null || Number.isFinite(t.usd));
    return ok ? t : null;
  } catch { return null; }
}

/** What we have written down about a wallet; null when it has never been looked up (or the record is not available). */
export function recordOf(owner: string, now = Date.now()): WalletRecord | null {
  const database = open(now); if (!database) return null;
  try {
    const seen = database.prepare("SELECT newest, more FROM wallet_seen WHERE owner = ?").get(owner) as { newest: string | null; more: number } | undefined;
    if (!seen) return null;
    const rows = database.prepare("SELECT sig, time, trade FROM wallet_tx WHERE owner = ? ORDER BY time DESC LIMIT ?").all(owner, RECORD_MAX) as { sig: string; time: number; trade: string | null }[];
    return { newest: seen.newest, more: !!seen.more, rows: rows.map((r) => ({ sig: r.sig, time: Number(r.time) || 0, trade: tradeFrom(r.trade) })) };
  } catch { return null; }
}

/** Write down what a look read: the new transactions, and where the next look starts. Returns false when nothing was written. */
export function keep(owner: string, newest: string | null, more: boolean, fresh: readonly Row[], now = Date.now(), max = RECORD_MAX): boolean {
  const database = open(now); if (!database) return false;
  try {
    database.exec("BEGIN");
    const put = database.prepare("INSERT OR REPLACE INTO wallet_tx (owner, sig, time, trade) VALUES (?, ?, ?, ?)");
    for (const r of fresh) put.run(owner, r.sig, Math.floor(r.time) || 0, r.trade ? JSON.stringify(r.trade) : null);
    database.prepare("INSERT INTO wallet_seen (owner, newest, more, looked_at) VALUES (?, ?, ?, ?) ON CONFLICT(owner) DO UPDATE SET newest = excluded.newest, more = excluded.more, looked_at = excluded.looked_at").run(owner, newest, more ? 1 : 0, now);
    // the record keeps a wallet's newest transactions; what falls off the end is the oldest
    database.prepare("DELETE FROM wallet_tx WHERE owner = ? AND sig IN (SELECT sig FROM wallet_tx WHERE owner = ? ORDER BY time DESC, sig LIMIT -1 OFFSET ?)").run(owner, owner, max);
    database.exec("COMMIT");
    if (now - swept > 86_400_000) { swept = now; forget(now); }
    return true;
  } catch (e) {
    try { database.exec("ROLLBACK"); } catch { /* nothing was open */ }
    console.error("[wallet-store] write failed: " + String((e as Error)?.message ?? e).slice(0, 160));
    return false;
  }
}

/** Forget the wallets nobody has looked at for ninety days. Returns how many. */
export function forget(now = Date.now()): number {
  const database = open(now); if (!database) return 0;
  try {
    const before = now - FORGET_MS;
    database.prepare("DELETE FROM wallet_tx WHERE owner IN (SELECT owner FROM wallet_seen WHERE looked_at < ?)").run(before);
    return Number(database.prepare("DELETE FROM wallet_seen WHERE looked_at < ?").run(before).changes) || 0;
  } catch { return 0; }
}

/** For the health report: is the record there, and how many wallets it holds. Counts only; nothing of a wallet is given out. */
export function storeState(now = Date.now()): { ok: boolean; wallets: number; transactions: number } {
  const database = open(now); if (!database) return { ok: false, wallets: 0, transactions: 0 };
  try {
    const n = (sql: string) => Number((database.prepare(sql).get() as { n?: number } | undefined)?.n) || 0;
    return { ok: true, wallets: n("SELECT COUNT(*) AS n FROM wallet_seen"), transactions: n("SELECT COUNT(*) AS n FROM wallet_tx") };
  } catch { return { ok: false, wallets: 0, transactions: 0 }; }
}

/** for tests: let go of the open file */
export function closeStore() { try { cached?.close(); } catch { /* already closed */ } cached = null; cachedPath = ""; failedAt = 0; swept = 0; }
