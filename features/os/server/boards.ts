/**
 * A wallet's boards on the server: one table in the database Points already keeps, keyed by the wallet that signed
 * in. A board is replaced only by a later version of itself; a deletion is kept as a mark with its time
 * (features/os/model/sync.ts says why). Nothing but the wallet's address identifies the owner.
 */
import { db } from "@/features/points/server/db";
import { MAX_BOARDS, cleanBoard, type Kept } from "@/features/os/model/sync";
import { WIDGETS, type Workspace } from "@/features/workspace/model";

const KINDS = Object.keys(WIDGETS);
let made = false;
function table() {
  const d = db();
  if (!made) {
    d.exec(`CREATE TABLE IF NOT EXISTS boards (
      pubkey TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL,
      updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (pubkey, id)
    );`);
    made = true;
  }
  return d;
}

export function boardsOf(pubkey: string): Kept[] {
  const rows = table().prepare("SELECT id, name, body, updated_at, deleted FROM boards WHERE pubkey = ? ORDER BY updated_at DESC LIMIT 200").all(pubkey) as { id: string; name: string; body: string; updated_at: number; deleted: number }[];
  return rows.map((r) => {
    let body: Workspace | null = null;
    if (!r.deleted) { try { body = cleanBoard(JSON.parse(r.body), KINDS); } catch { body = null; } }
    return { id: r.id, name: r.name, updatedAt: Number(r.updated_at), deleted: !!r.deleted || !body, body };
  });
}

/** Store what the device sent: each board made safe first, kept only if it is later than what is there. Returns how many were refused. */
export function saveBoards(pubkey: string, boards: unknown[], removed: { id: string; at: number }[]): { refused: number } {
  const d = table();
  let refused = 0;
  const live = (d.prepare("SELECT COUNT(*) AS n FROM boards WHERE pubkey = ? AND deleted = 0").get(pubkey) as { n: number }).n;
  const has = d.prepare("SELECT 1 AS x FROM boards WHERE pubkey = ? AND id = ? AND deleted = 0");
  const put = d.prepare(`INSERT INTO boards (pubkey, id, name, body, updated_at, deleted) VALUES (?, ?, ?, ?, ?, 0)
    ON CONFLICT(pubkey, id) DO UPDATE SET name = excluded.name, body = excluded.body, updated_at = excluded.updated_at, deleted = 0 WHERE excluded.updated_at > boards.updated_at`);
  let added = 0;
  for (const raw of boards.slice(0, MAX_BOARDS)) {
    const b = cleanBoard(raw, KINDS);
    if (!b) { refused++; continue; }
    if (!has.get(pubkey, b.id)) { if (live + added >= MAX_BOARDS) { refused++; continue; } added++; }
    put.run(pubkey, b.id, b.name, JSON.stringify(b), b.updatedAt);
  }
  const mark = d.prepare(`INSERT INTO boards (pubkey, id, name, body, updated_at, deleted) VALUES (?, ?, '', '', ?, 1)
    ON CONFLICT(pubkey, id) DO UPDATE SET body = '', updated_at = excluded.updated_at, deleted = 1 WHERE excluded.updated_at >= boards.updated_at`);
  for (const r of removed.slice(0, 100)) if (typeof r?.id === "string" && /^ws-[a-z0-9]{3,24}$/.test(r.id) && Number.isFinite(Number(r.at))) mark.run(pubkey, r.id, Math.min(Math.round(Number(r.at)), Date.now() + 86_400_000));
  return { refused };
}
