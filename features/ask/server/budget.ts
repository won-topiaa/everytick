/**
 * Ask's limits, kept in DATA_DIR/ask-usage.sqlite so a restart or a second web process cannot reset them
 * (owner, 5 Dec 2026): questions per wallet per UTC day, this server's share of the questions per UTC day, and this
 * server's share of the month's spending (UTC month), counted from the API's own usage. A question holds
 * RESERVE_USD against the month while it runs, so questions running at once cannot pass the cap; a hold left by a
 * crashed process lapses after HOLD_MS.
 *
 * The daily and monthly caps are for the whole site, and the two servers do not share a database: each server is
 * given a share (EVERYTICK_ASK_DAILY, EVERYTICK_ASK_MONTHLY_USD) and the shares must add up to no more than the
 * site's caps. Unset or invalid means 0: Ask is off on that server.
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tuneSqlite } from "../../../lib/server/sqlite-tuning.ts";
import { RESERVE_USD } from "./cost.ts";

export const HOLD_MS = 10 * 60_000;
export const MAX_RUNNING = 4;

export interface AskLimits { perWallet: number; daily: number; monthlyUsd: number }

function count(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  return value.trim() && Number.isSafeInteger(n) && n >= 0 ? n : 0;
}
function dollars(value: string | undefined): number {
  const n = Number(value);
  return value !== undefined && value.trim() && Number.isFinite(n) && n >= 0 && n <= 10_000 ? n : 0;
}
export function limitsFrom(env: Record<string, string | undefined> = process.env): AskLimits {
  return { perWallet: count(env.EVERYTICK_ASK_PER_WALLET, 10), daily: count(env.EVERYTICK_ASK_DAILY, 0), monthlyUsd: dollars(env.EVERYTICK_ASK_MONTHLY_USD) };
}
export const limitsOn = (l: AskLimits) => l.perWallet > 0 && l.daily > 0 && l.monthlyUsd > 0;

export type Refusal = "wallet" | "day" | "month" | "busy";
const dayOf = (now: Date) => now.toISOString().slice(0, 10);
const monthOf = (now: Date) => now.toISOString().slice(0, 7);
const defaultFile = () => join(process.env.DATA_DIR || "/opt/everytick-terminal/data", "ask-usage.sqlite");

function open<T>(file: string, fn: (db: DatabaseSync) => T): T {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    tuneSqlite(db);
    db.exec(`CREATE TABLE IF NOT EXISTS ask_usage (day TEXT PRIMARY KEY, questions INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS ask_wallet (day TEXT NOT NULL, wallet TEXT NOT NULL, questions INTEGER NOT NULL, PRIMARY KEY (day, wallet));
      CREATE TABLE IF NOT EXISTS ask_month (month TEXT PRIMARY KEY, usd REAL NOT NULL);
      CREATE TABLE IF NOT EXISTS ask_hold (id INTEGER PRIMARY KEY AUTOINCREMENT, usd REAL NOT NULL, at INTEGER NOT NULL);`);
    return fn(db);
  } finally { db.close(); }
}
function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
}
const one = (db: DatabaseSync, sql: string, ...p: (string | number)[]) => Number((db.prepare(sql).get(...p) as { n: number | null } | undefined)?.n ?? 0);
const spentIn = (db: DatabaseSync, month: string) => one(db, "SELECT usd AS n FROM ask_month WHERE month = ?", month);

export interface Status { left: number; max: number; closed: "day" | "month" | null }

/** what a wallet (or no one) has left today, and whether Ask is closed for the day or the month */
export function status(wallet: string | null, now = new Date(), limits = limitsFrom(), file = defaultFile()): Status {
  return open(file, (db) => {
    const day = dayOf(now);
    const used = wallet ? one(db, "SELECT questions AS n FROM ask_wallet WHERE day = ? AND wallet = ?", day, wallet) : 0;
    const closed = spentIn(db, monthOf(now)) + RESERVE_USD > limits.monthlyUsd ? "month"
      : one(db, "SELECT questions AS n FROM ask_usage WHERE day = ?", day) >= limits.daily ? "day" : null;
    return { left: Math.max(0, limits.perWallet - used), max: limits.perWallet, closed };
  });
}

export type Begun = { ok: true; hold: number; day: string; left: number } | { ok: false; why: Refusal; left: number };

/** take one question for a wallet: its count, the server's count and a hold on the month, all or nothing */
export function begin(wallet: string, now = new Date(), limits = limitsFrom(), file = defaultFile()): Begun {
  return open(file, (db) => tx(db, () => {
    const day = dayOf(now), at = now.getTime();
    db.prepare("DELETE FROM ask_hold WHERE at < ?").run(at - HOLD_MS);
    const used = one(db, "SELECT questions AS n FROM ask_wallet WHERE day = ? AND wallet = ?", day, wallet);
    const left = Math.max(0, limits.perWallet - used);
    const held = one(db, "SELECT SUM(usd) AS n FROM ask_hold"), running = one(db, "SELECT COUNT(*) AS n FROM ask_hold");
    if (spentIn(db, monthOf(now)) + held + RESERVE_USD > limits.monthlyUsd) return { ok: false, why: "month", left } as const;
    if (used >= limits.perWallet) return { ok: false, why: "wallet", left } as const;
    if (one(db, "SELECT questions AS n FROM ask_usage WHERE day = ?", day) >= limits.daily) return { ok: false, why: "day", left } as const;
    if (running >= MAX_RUNNING) return { ok: false, why: "busy", left } as const;
    db.prepare("INSERT INTO ask_wallet (day, wallet, questions) VALUES (?, ?, 1) ON CONFLICT(day, wallet) DO UPDATE SET questions = questions + 1").run(day, wallet);
    db.prepare("INSERT INTO ask_usage (day, questions) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET questions = questions + 1").run(day);
    const hold = Number(db.prepare("INSERT INTO ask_hold (usd, at) VALUES (?, ?)").run(RESERVE_USD, at).lastInsertRowid);
    const old = new Date(at - 7 * 86400_000).toISOString().slice(0, 10);
    db.prepare("DELETE FROM ask_usage WHERE day < ?").run(old);
    db.prepare("DELETE FROM ask_wallet WHERE day < ?").run(old);
    return { ok: true, hold, day, left: left - 1 } as const;
  }));
}

/** a question is over: release its hold and add what it cost; one that cost nothing (the API never answered) is given back */
export function settle(b: { hold: number; day: string }, wallet: string, usd: number, now = new Date(), file = defaultFile()): void {
  open(file, (db) => tx(db, () => {
    db.prepare("DELETE FROM ask_hold WHERE id = ?").run(b.hold);
    if (usd > 0) {
      db.prepare("INSERT INTO ask_month (month, usd) VALUES (?, ?) ON CONFLICT(month) DO UPDATE SET usd = usd + excluded.usd").run(monthOf(now), usd);
      return;
    }
    db.prepare("UPDATE ask_wallet SET questions = questions - 1 WHERE day = ? AND wallet = ? AND questions > 0").run(b.day, wallet);
    db.prepare("UPDATE ask_usage SET questions = questions - 1 WHERE day = ? AND questions > 0").run(b.day);
  }));
}
