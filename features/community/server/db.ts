/**
 * Talk's store (features/community/model/talk.ts): posts, likes and reports in a SQLite file beside the points
 * database, on the web primary where wallet sessions are kept.
 */
import "server-only";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tuneSqlite } from "@/lib/server/sqlite-tuning";
import { DAY_LIMIT, GAP_MS, HIDE_AT, type Post } from "../model/talk";

let cached: DatabaseSync | null = null;
function db(): DatabaseSync {
  if (cached) return cached;
  const path = process.env.TALK_DB || join(dirname(process.env.POINTS_DB || "/opt/everytick-terminal/data/points.sqlite"), "talk.sqlite");
  mkdirSync(dirname(path), { recursive: true });
  const d = new DatabaseSync(path);
  tuneSqlite(d, { cacheKb: 8000 });
  d.exec(`
    CREATE TABLE IF NOT EXISTS posts (id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, wallet TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL, held REAL, held_usd REAL, hidden INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS posts_room ON posts (room, id DESC);
    CREATE INDEX IF NOT EXISTS posts_wallet ON posts (wallet, at DESC);
    CREATE TABLE IF NOT EXISTS likes (post INTEGER NOT NULL, wallet TEXT NOT NULL, PRIMARY KEY (post, wallet));
    CREATE TABLE IF NOT EXISTS reports (post INTEGER NOT NULL, wallet TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (post, wallet));
  `);
  cached = d;
  return d;
}

type Row = { id: number; room: string; wallet: string; body: string; at: number; held: number | null; held_usd: number | null; likes: number; liked: number };
/** A room's posts, newest first or most liked; hidden ones are left out. */
export function listPosts(room: string, me: string | null, sort: "new" | "top", before: number | null, limit = 30): Post[] {
  const order = sort === "top" ? "likes DESC, p.id DESC" : "p.id DESC";
  const rows = db().prepare(`SELECT p.id, p.room, p.wallet, p.body, p.at, p.held, p.held_usd,
      (SELECT COUNT(*) FROM likes l WHERE l.post = p.id) AS likes,
      (SELECT COUNT(*) FROM likes l WHERE l.post = p.id AND l.wallet = ?) AS liked
    FROM posts p WHERE p.room = ? AND p.hidden = 0 ${before ? "AND p.id < ?" : ""} ORDER BY ${order} LIMIT ?`)
    .all(...([me || "", room, ...(before ? [before] : []), limit] as (string | number)[])) as Row[];
  return rows.map((r) => ({ id: r.id, room: r.room, wallet: r.wallet, body: r.body, at: r.at, likes: r.likes, liked: r.liked > 0, mine: r.wallet === me, held: r.held, heldUsd: r.held_usd }));
}
/** Why this wallet cannot post right now (too soon, or the day's posts used up); null when it can. */
export function postLimit(wallet: string, now = Date.now()): string | null {
  const last = db().prepare("SELECT at FROM posts WHERE wallet = ? ORDER BY at DESC LIMIT 1").get(wallet) as { at: number } | undefined;
  if (last && now - last.at < GAP_MS) return "Wait a few seconds before posting again.";
  const n = db().prepare("SELECT COUNT(*) AS n FROM posts WHERE wallet = ? AND at > ?").get(wallet, now - 86_400_000) as { n: number };
  if (n.n >= DAY_LIMIT) return "That is the day's posts for this wallet. Back tomorrow.";
  return null;
}
export function samePost(wallet: string, room: string, body: string): boolean {
  return !!db().prepare("SELECT 1 FROM posts WHERE wallet = ? AND room = ? AND body = ? AND at > ? LIMIT 1").get(wallet, room, body, Date.now() - 86_400_000);
}
export function addPost(room: string, wallet: string, body: string, held: number | null, heldUsd: number | null): number {
  const r = db().prepare("INSERT INTO posts (room, wallet, body, at, held, held_usd) VALUES (?, ?, ?, ?, ?, ?)").run(room, wallet, body, Date.now(), held, heldUsd);
  return Number(r.lastInsertRowid);
}
export function toggleLike(post: number, wallet: string): boolean {
  const had = db().prepare("SELECT 1 FROM likes WHERE post = ? AND wallet = ?").get(post, wallet);
  if (had) { db().prepare("DELETE FROM likes WHERE post = ? AND wallet = ?").run(post, wallet); return false; }
  db().prepare("INSERT OR IGNORE INTO likes (post, wallet) VALUES (?, ?)").run(post, wallet);
  return true;
}
/** A report; the post is hidden once wallets other than its author report it HIDE_AT times. */
export function report(post: number, wallet: string): void {
  db().prepare("INSERT OR IGNORE INTO reports (post, wallet, at) VALUES (?, ?, ?)").run(post, wallet, Date.now());
  const n = db().prepare("SELECT COUNT(*) AS n FROM reports r JOIN posts p ON p.id = r.post WHERE r.post = ? AND r.wallet <> p.wallet").get(post) as { n: number };
  if (n.n >= HIDE_AT) db().prepare("UPDATE posts SET hidden = 1 WHERE id = ?").run(post);
}
/** The author deletes their own post. */
export function removeOwn(post: number, wallet: string): boolean {
  return db().prepare("UPDATE posts SET hidden = 2 WHERE id = ? AND wallet = ?").run(post, wallet).changes > 0;
}
