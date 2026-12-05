import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tuneSqlite } from "../../../lib/server/sqlite-tuning.ts";

export function dailyLimit(value: string | undefined): number {
  if (value === undefined) return 3000;
  const n = Number(value);
  return value.trim() && Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

/** An atomic reservation survives restarts and is shared by web processes on this server. */
export function takeDaily(now = new Date(), limit = dailyLimit(process.env.EVERYTICK_ASK_DAILY), file = join(process.env.DATA_DIR || "/opt/everytick-terminal/data", "ask-usage.sqlite")): boolean {
  if (limit <= 0) return false;
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    tuneSqlite(db);
    db.exec("CREATE TABLE IF NOT EXISTS ask_usage (day TEXT PRIMARY KEY, questions INTEGER NOT NULL)");
    const day = now.toISOString().slice(0, 10);
    const result = db.prepare(`
      INSERT INTO ask_usage (day, questions) VALUES (?, 1)
      ON CONFLICT(day) DO UPDATE SET questions = questions + 1 WHERE questions < ?
    `).run(day, limit);
    db.prepare("DELETE FROM ask_usage WHERE day < ?").run(new Date(now.getTime() - 7 * 86400_000).toISOString().slice(0, 10));
    return result.changes === 1;
  } finally {
    db.close();
  }
}
