import "server-only";
/**
 * What the bot remembers, in one SQLite file beside the points database on the primary: which wallet each chat is
 * linked to (proved by the wallet's own signature), one-time link tokens, prepared orders waiting for a signature,
 * and each chat's rules. The bot loop and the link and done routes run in the same worker on the same host and
 * share the file (WAL). The standby runs no bot.
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import type { Rule } from "../model/rules";

let cached: DatabaseSync | null = null;
export function tgdb(): DatabaseSync {
  if (cached) return cached;
  const path = process.env.TG_DB || join(dirname(process.env.POINTS_DB || "/opt/everytick-terminal/data/points.sqlite"), "telegram.sqlite");
  mkdirSync(dirname(path), { recursive: true });
  const d = new DatabaseSync(path);
  d.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS links (chat INTEGER PRIMARY KEY, wallet TEXT NOT NULL, username TEXT, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS link_tokens (token TEXT PRIMARY KEY, chat INTEGER NOT NULL, username TEXT, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS intents (id TEXT PRIMARY KEY, chat INTEGER NOT NULL, wallet TEXT NOT NULL, plan TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', signature TEXT, said INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS intents_signature ON intents(signature);
    CREATE TABLE IF NOT EXISTS intent_messages (digest TEXT PRIMARY KEY, intent_id TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS intent_messages_expiry ON intent_messages(expires);
    CREATE TABLE IF NOT EXISTS rules (id TEXT PRIMARY KEY, chat INTEGER NOT NULL, symbol TEXT NOT NULL, dir TEXT NOT NULL, price REAL NOT NULL, action TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  `);
  // Older receipts did not identify the order message. Keep them readable as historical reports.
  d.exec("BEGIN IMMEDIATE");
  try {
    if (!d.prepare("PRAGMA table_info(intents)").all().some(column => column.name === "receipt_digest")) {
      d.exec("ALTER TABLE intents ADD COLUMN receipt_digest TEXT");
    }
    d.exec("COMMIT");
  } catch (error) {
    d.exec("ROLLBACK");
    d.close();
    throw error;
  }
  cached = d;
  return d;
}

export const newId = (bytes = 12) => crypto.randomBytes(bytes).toString("base64url");

export function walletOf(chat: number): string | null {
  const r = tgdb().prepare("SELECT wallet FROM links WHERE chat = ?").get(chat) as { wallet: string } | undefined;
  return r?.wallet ?? null;
}
/** the chats linked to a wallet (a wallet can be linked from more than one chat) */
export function chatsOf(wallet: string): number[] { return (tgdb().prepare("SELECT chat FROM links WHERE wallet = ?").all(wallet) as { chat: number }[]).map((r) => r.chat); }
export function linkToken(chat: number, username: string | null): string {
  const token = newId(18), now = Date.now();
  tgdb().prepare("DELETE FROM link_tokens WHERE expires < ?").run(now);
  tgdb().prepare("INSERT INTO link_tokens (token, chat, username, expires) VALUES (?, ?, ?, ?)").run(token, chat, username, now + 15 * 60_000);
  return token;
}
/** Uses the token once: the chat it was made for, or null when it is unknown or older than 15 minutes. */
export function takeLinkToken(token: string): { chat: number; username: string | null } | null {
  const row = tgdb().prepare("DELETE FROM link_tokens WHERE token = ? RETURNING chat, username, expires").get(token) as
    { chat: number; username: string | null; expires: number } | undefined;
  return row && row.expires >= Date.now() ? { chat: row.chat, username: row.username } : null;
}
export function link(chat: number, wallet: string, username: string | null) {
  tgdb().prepare("INSERT INTO links (chat, wallet, username, at) VALUES (?, ?, ?, ?) ON CONFLICT(chat) DO UPDATE SET wallet = excluded.wallet, username = excluded.username, at = excluded.at").run(chat, wallet, username, Date.now());
}
export function unlink(chat: number) { tgdb().prepare("DELETE FROM links WHERE chat = ?").run(chat); }

export interface Intent { id: string; chat: number; wallet: string; plan: Record<string, unknown>; created: number; expires: number; status: string; signature: string | null; receipt_digest: string | null; said: number }
const intentOf = (r: Record<string, unknown> | undefined): Intent | null => (r ? { ...(r as unknown as Intent), plan: JSON.parse(String(r.plan)) } : null);
export function newIntent(chat: number, wallet: string, plan: Record<string, unknown>, ttlMs = 10 * 60_000): Intent {
  const id = newId(12), now = Date.now();
  tgdb().prepare("INSERT INTO intents (id, chat, wallet, plan, created, expires) VALUES (?, ?, ?, ?, ?, ?)").run(id, chat, wallet, JSON.stringify(plan), now, now + ttlMs);
  return { id, chat, wallet, plan, created: now, expires: now + ttlMs, status: "open", signature: null, receipt_digest: null, said: 0 };
}
export function intent(id: string): Intent | null { return intentOf(tgdb().prepare("SELECT * FROM intents WHERE id = ?").get(id) as Record<string, unknown> | undefined); }
export function rememberMessage(id: string, digest: string, now = Date.now()): boolean {
  const d = tgdb();
  d.prepare("DELETE FROM intent_messages WHERE expires < ?").run(now - 20 * 60_000);
  d.prepare("INSERT OR IGNORE INTO intent_messages SELECT ?, id, expires FROM intents WHERE id = ? AND status = 'open' AND expires >= ?")
    .run(digest, id, now);
  return !!d.prepare("SELECT 1 FROM intent_messages JOIN intents ON intents.id = intent_id WHERE digest = ? AND intent_id = ? AND status = 'open' AND intents.expires >= ?")
    .get(digest, id, now);
}

export function recordSignature(id: string, digest: string, signature: string, now = Date.now()): boolean {
  const d = tgdb();
  const result = d.prepare(`UPDATE intents SET status = 'checking', signature = ?, receipt_digest = ?
    WHERE id = ? AND status = 'open' AND expires >= ?
    AND NOT EXISTS (SELECT 1 FROM intents prior WHERE prior.signature = ?)
    AND EXISTS (SELECT 1 FROM intent_messages WHERE intent_id = intents.id AND digest = ?)`)
    .run(signature, digest, id, now, signature, digest);
  if (result.changes === 1) return true;
  return !!d.prepare("SELECT 1 FROM intents WHERE id = ? AND signature = ? AND receipt_digest = ?").get(id, signature, digest);
}

export function checking(afterId: string): { id: string; signature: string; expires: number }[] {
  return tgdb().prepare("SELECT id, signature, expires FROM intents WHERE status = 'checking' AND id > ? ORDER BY id LIMIT 64").all(afterId) as
    { id: string; signature: string; expires: number }[];
}

export function finishReceipt(id: string, status: "sent" | "failed" | "unconfirmed") {
  tgdb().prepare("UPDATE intents SET status = ? WHERE id = ? AND status = 'checking'").run(status, id);
}
/** Orders signed (or failed) on the page that the chat has not been told about yet. */
export function unsaid(): Intent[] {
  return (tgdb().prepare("SELECT * FROM intents WHERE status IN ('sent','failed','unconfirmed') AND said = 0 LIMIT 50").all() as Record<string, unknown>[]).map((r) => intentOf(r)!);
}
export function said(id: string) { tgdb().prepare("UPDATE intents SET said = 1 WHERE id = ?").run(id); }

export function rulesOf(chat: number): Rule[] {
  return (tgdb().prepare("SELECT * FROM rules WHERE chat = ? ORDER BY created").all(chat) as Record<string, unknown>[]).map(ruleOf);
}
export function allRules(): Rule[] { return (tgdb().prepare("SELECT * FROM rules").all() as Record<string, unknown>[]).map(ruleOf); }
const ruleOf = (r: Record<string, unknown>): Rule => ({ id: String(r.id), chat: Number(r.chat), symbol: String(r.symbol), dir: r.dir === "below" ? "below" : "above", price: Number(r.price), action: JSON.parse(String(r.action)), created: Number(r.created) });
export function addRule(r: Omit<Rule, "id" | "created">): Rule {
  const full: Rule = { ...r, id: newId(8), created: Date.now() };
  tgdb().prepare("INSERT INTO rules (id, chat, symbol, dir, price, action, created) VALUES (?, ?, ?, ?, ?, ?, ?)").run(full.id, full.chat, full.symbol, full.dir, full.price, JSON.stringify(full.action), full.created);
  return full;
}
export function deleteRule(id: string) { tgdb().prepare("DELETE FROM rules WHERE id = ?").run(id); }

export function kvGet(k: string): string | null { return (tgdb().prepare("SELECT v FROM kv WHERE k = ?").get(k) as { v: string } | undefined)?.v ?? null; }
export function kvSet(k: string, v: string) { tgdb().prepare("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, v); }
