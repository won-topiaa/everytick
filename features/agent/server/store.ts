/**
 * What a wallet's agent keeps: its notes on the trader (encrypted at rest, a key per wallet derived from a server
 * secret, so the file alone reads as noise) and what it spent today. Next to the points database.
 */
import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import type { Spent } from "@/features/agent/model/sandbox";
import { append, type DecisionBody, type Entry } from "@/features/agent/model/declog";

let db: DatabaseSync | null = null;
function open(): DatabaseSync {
  if (db) return db;
  const path = process.env.AGENT_DB || join(dirname(process.env.POINTS_DB || "/opt/everytick-terminal/data/points.sqlite"), "agent.sqlite");
  db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=400;
    CREATE TABLE IF NOT EXISTS notes (wallet TEXT PRIMARY KEY, iv BLOB NOT NULL, tag BLOB NOT NULL, data BLOB NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS spent (wallet TEXT PRIMARY KEY, day TEXT NOT NULL, turns INTEGER NOT NULL, tokens INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS watch (wallet TEXT PRIMARY KEY, since INTEGER NOT NULL, snap TEXT);
    CREATE TABLE IF NOT EXISTS decision (wallet TEXT NOT NULL, seq INTEGER NOT NULL, prev TEXT NOT NULL, hash TEXT NOT NULL, iv BLOB NOT NULL, tag BLOB NOT NULL, data BLOB NOT NULL, PRIMARY KEY (wallet, seq)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS inbox (id INTEGER PRIMARY KEY AUTOINCREMENT, wallet TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, urgent INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0, UNIQUE (wallet, key));`);
  return db;
}

function keyFor(wallet: string): Buffer {
  const secret = process.env.AGENT_NOTES_KEY || process.env.API_KEY_SECRET || "";
  if (secret.length < 32) throw new Error("Agent notes have no key on this server.");
  return Buffer.from(hkdfSync("sha256", secret, "everytick-agent-notes", wallet, 32));
}

export function readNotes(wallet: string): string {
  const row = open().prepare("SELECT iv, tag, data FROM notes WHERE wallet = ?").get(wallet) as { iv: Uint8Array; tag: Uint8Array; data: Uint8Array } | undefined;
  if (!row) return "";
  try {
    const d = createDecipheriv("aes-256-gcm", keyFor(wallet), row.iv);
    d.setAuthTag(Buffer.from(row.tag));
    return Buffer.concat([d.update(row.data), d.final()]).toString("utf8");
  } catch { return ""; }
}

export function writeNotes(wallet: string, notes: string) {
  if (!notes) { open().prepare("DELETE FROM notes WHERE wallet = ?").run(wallet); return; }
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyFor(wallet), iv);
  const data = Buffer.concat([c.update(notes, "utf8"), c.final()]);
  open().prepare("INSERT INTO notes (wallet, iv, tag, data, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(wallet) DO UPDATE SET iv = excluded.iv, tag = excluded.tag, data = excluded.data, at = excluded.at")
    .run(wallet, iv, c.getAuthTag(), data, Date.now());
}

export function readSpent(wallet: string): Spent | null {
  return (open().prepare("SELECT day, turns, tokens FROM spent WHERE wallet = ?").get(wallet) as Spent | undefined) || null;
}

export function writeSpent(wallet: string, s: Spent) {
  open().prepare("INSERT INTO spent (wallet, day, turns, tokens) VALUES (?, ?, ?, ?) ON CONFLICT(wallet) DO UPDATE SET day = excluded.day, turns = excluded.turns, tokens = excluded.tokens").run(wallet, s.day, s.turns, s.tokens);
}

/** wallets whose agent watches while they are away (the trader turns it on in the Agent block) */
export function setWatch(wallet: string, on: boolean) {
  if (on) open().prepare("INSERT INTO watch (wallet, since, snap) VALUES (?, ?, NULL) ON CONFLICT(wallet) DO NOTHING").run(wallet, Date.now());
  else open().prepare("DELETE FROM watch WHERE wallet = ?").run(wallet);
}
export function watching(wallet: string): boolean { return !!open().prepare("SELECT 1 FROM watch WHERE wallet = ?").get(wallet); }
export function watched(limit = 200): { wallet: string; snap: string | null }[] {
  return open().prepare("SELECT wallet, snap FROM watch ORDER BY since LIMIT ?").all(limit) as { wallet: string; snap: string | null }[];
}
export function saveSnap(wallet: string, snap: string) { open().prepare("UPDATE watch SET snap = ? WHERE wallet = ?").run(snap, wallet); }

export interface InboxItem { id: number; at: number; kind: string; urgent: boolean; title: string; body: string; seen: boolean }
/** an event, once per key (a repeat of the same event is not a second message) */
export function post(wallet: string, e: { key: string; kind: string; urgent: boolean; title: string; body: string }): boolean {
  const r = open().prepare("INSERT OR IGNORE INTO inbox (wallet, key, at, kind, urgent, title, body) VALUES (?, ?, ?, ?, ?, ?, ?)").run(wallet, e.key, Date.now(), e.kind, e.urgent ? 1 : 0, e.title, e.body);
  // the block shows the last few; a wallet's inbox keeps its last 100, so a busy account does not grow it forever
  if (Number(r.changes) > 0) open().prepare("DELETE FROM inbox WHERE wallet = ? AND id NOT IN (SELECT id FROM inbox WHERE wallet = ? ORDER BY at DESC, id DESC LIMIT 100)").run(wallet, wallet);
  return Number(r.changes) > 0;
}
export function inbox(wallet: string, limit = 20): InboxItem[] {
  return (open().prepare("SELECT id, at, kind, urgent, title, body, seen FROM inbox WHERE wallet = ? ORDER BY at DESC LIMIT ?").all(wallet, limit) as { id: number; at: number; kind: string; urgent: number; title: string; body: string; seen: number }[])
    .map((r) => ({ ...r, urgent: !!r.urgent, seen: !!r.seen }));
}
export function markSeen(wallet: string) { open().prepare("UPDATE inbox SET seen = 1 WHERE wallet = ? AND seen = 0").run(wallet); }

/**
 * The wallet's decision log (features/agent/model/declog.ts). Hashes are kept in the clear, so the chain can be
 * checked without the key; each entry's body is encrypted like the notes, so the file alone does not say what a
 * wallet's agent proposed. Appending reads the last entry and writes the next inside one transaction.
 */
export function appendDecision(wallet: string, body: DecisionBody): Entry {
  const d = open();
  d.exec("BEGIN IMMEDIATE");
  try {
    const last = d.prepare("SELECT seq, hash FROM decision WHERE wallet = ? ORDER BY seq DESC LIMIT 1").get(wallet) as { seq: number; hash: string } | undefined;
    const e = append(last ? { seq: Number(last.seq), hash: last.hash } : null, body);
    const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", keyFor(wallet), iv);
    const data = Buffer.concat([c.update(JSON.stringify(body), "utf8"), c.final()]);
    d.prepare("INSERT INTO decision (wallet, seq, prev, hash, iv, tag, data) VALUES (?, ?, ?, ?, ?, ?, ?)").run(wallet, e.seq, e.prev, e.hash, iv, c.getAuthTag(), data);
    d.exec("COMMIT");
    return e;
  } catch (err) { d.exec("ROLLBACK"); throw err; }
}
/** the wallet's log, oldest first (the last `limit` entries; the whole chain for a check) */
export function decisions(wallet: string, limit = 0): Entry[] {
  const rows = (limit > 0
    ? open().prepare("SELECT * FROM (SELECT seq, prev, hash, iv, tag, data FROM decision WHERE wallet = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq").all(wallet, limit)
    : open().prepare("SELECT seq, prev, hash, iv, tag, data FROM decision WHERE wallet = ? ORDER BY seq").all(wallet)) as { seq: number; prev: string; hash: string; iv: Uint8Array; tag: Uint8Array; data: Uint8Array }[];
  const out: Entry[] = [];
  for (const r of rows) {
    try {
      const dec = createDecipheriv("aes-256-gcm", keyFor(wallet), r.iv);
      dec.setAuthTag(Buffer.from(r.tag));
      out.push({ seq: Number(r.seq), prev: r.prev, hash: r.hash, body: JSON.parse(Buffer.concat([dec.update(r.data), dec.final()]).toString("utf8")) as DecisionBody });
    } catch { /* an entry that does not open is left out: the check then says where the chain stops holding */ }
  }
  return out;
}
/** whether a hash is one of the wallet's proposals (an outcome may only be written for one) */
export function isProposal(wallet: string, hash: string): boolean {
  return decisions(wallet).some((e) => e.hash === hash && e.body.kind === "proposal");
}
