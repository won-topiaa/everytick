/**
 * Maker accounts and their event log, in the same SQLite file as the points ledger, so quote samples land
 * where the points sync reads them.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const STATUSES = ["pending", "active", "degraded", "paused", "stopping", "stopped"];

export function openStore(path = process.env.POINTS_DB || "/opt/everytick-terminal/data/points.sqlite") {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS maker_accounts (
      owner TEXT PRIMARY KEY,
      market TEXT NOT NULL,
      params TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'paper',
      status TEXT NOT NULL,
      reason TEXT,
      delegate TEXT NOT NULL,
      sealed TEXT NOT NULL,
      start_equity REAL,
      paper_base REAL NOT NULL DEFAULT 0,
      paper_cash REAL NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS maker_events (
      owner TEXT NOT NULL,
      time INTEGER NOT NULL,
      kind TEXT NOT NULL,
      detail TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS maker_events_owner ON maker_events(owner, time);
    CREATE TABLE IF NOT EXISTS maker_retired (
      owner TEXT NOT NULL,
      delegate TEXT NOT NULL,
      sealed TEXT NOT NULL,
      retired_at INTEGER NOT NULL,
      PRIMARY KEY (owner, delegate)
    );
    CREATE TABLE IF NOT EXISTS quote_samples (
      pubkey TEXT NOT NULL,
      market TEXT NOT NULL,
      minute INTEGER NOT NULL,
      mark REAL NOT NULL,
      bid_px REAL,
      ask_px REAL,
      bid_usd REAL NOT NULL,
      ask_usd REAL NOT NULL,
      PRIMARY KEY (pubkey, market, minute)
    );
  `);
  const now = () => Math.floor(Date.now() / 1000);
  const row = (r) => r && { ...r, params: JSON.parse(r.params) };
  return {
    db,
    get(owner) { return row(db.prepare("SELECT * FROM maker_accounts WHERE owner = ?").get(owner)); },
    active() { return db.prepare("SELECT * FROM maker_accounts WHERE status IN ('active', 'degraded', 'stopping')").all().map(row); },
    create(owner, { market, params, mode, delegate, sealed }) {
      db.prepare(`INSERT INTO maker_accounts (owner, market, params, mode, status, delegate, sealed, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)
        ON CONFLICT(owner) DO UPDATE SET market = excluded.market, params = excluded.params, mode = excluded.mode, status = 'pending',
          reason = NULL, delegate = excluded.delegate, sealed = excluded.sealed, start_equity = NULL, paper_base = 0, paper_cash = 0, updated_at = excluded.updated_at`)
        .run(owner, market, JSON.stringify(params), mode, delegate, sealed, now(), now());
      return this.get(owner);
    },
    set(owner, fields) {
      const keys = Object.keys(fields);
      if (!keys.length) return this.get(owner);
      const vals = keys.map((k) => (k === "params" ? JSON.stringify(fields[k]) : fields[k]));
      db.prepare(`UPDATE maker_accounts SET ${keys.map((k) => k + " = ?").join(", ")}, updated_at = ? WHERE owner = ?`).run(...vals, now(), owner);
      return this.get(owner);
    },
    /** like set, but only while the status is still `expect` (an owner's stop wins over a tick's write) */
    setIf(owner, expect, fields) {
      const keys = Object.keys(fields);
      if (!keys.length) return this.get(owner);
      const vals = keys.map((k) => (k === "params" ? JSON.stringify(fields[k]) : fields[k]));
      db.prepare(`UPDATE maker_accounts SET ${keys.map((k) => k + " = ?").join(", ")}, updated_at = ? WHERE owner = ? AND status = ?`).run(...vals, now(), owner, expect);
      return this.get(owner);
    },
    retire(owner, delegate, sealed) {
      db.prepare("INSERT INTO maker_retired (owner, delegate, sealed, retired_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING").run(owner, delegate, sealed, now());
    },
    retired() { return db.prepare("SELECT owner, delegate, sealed FROM maker_retired").all(); },
    unretire(owner, delegate) { db.prepare("DELETE FROM maker_retired WHERE owner = ? AND delegate = ?").run(owner, delegate); },
    event(owner, kind, detail) {
      db.prepare("INSERT INTO maker_events (owner, time, kind, detail) VALUES (?, ?, ?, ?)").run(owner, now(), kind, String(detail).slice(0, 500));
    },
    events(owner, limit = 30) { return db.prepare("SELECT time, kind, detail FROM maker_events WHERE owner = ? ORDER BY time DESC, rowid DESC LIMIT ?").all(owner, limit); },
    sample(owner, s) {
      db.prepare(`INSERT INTO quote_samples (pubkey, market, minute, mark, bid_px, ask_px, bid_usd, ask_usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(pubkey, market, minute) DO NOTHING`).run(owner, s.market, s.time, s.mark, s.bidPx, s.askPx, s.bidUsd, s.askUsd);
    },
    uptime(owner, since) {
      return db.prepare("SELECT COUNT(*) AS n FROM quote_samples WHERE pubkey = ? AND minute >= ?").get(owner, since).n;
    },
  };
}
