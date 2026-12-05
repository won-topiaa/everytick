import "server-only";
/**
 * Reported answers (owner, 3 Dec 2026: "store only the answers people report"). Each question is remembered in
 * memory for an hour with the DATA it was answered from, so a report can keep what the model saw; nothing else is
 * written down. A report is one JSON line in DATA_DIR/ask-reports.jsonl: the time, the token, the interval, the
 * question, the answer, the reason and that DATA. No address, wallet or session goes in.
 */
import { appendFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { shared } from "@/lib/server/shared";

const FILE = path.join(process.env.DATA_DIR || "/opt/everytick-terminal/data", "ask-reports.jsonl");
/** the file stops growing here until someone reads and clears it */
const MAX_BYTES = 5 * 1024 * 1024;
const KEEP_MS = 3600_000, KEEP_N = 500;

interface Asked { at: number; mint: string; symbol: string; interval: number; question: string; data: string }
const asked = shared("askRecent", () => new Map<string, Asked>());

/** remember a question and its DATA for an hour; the id goes to the screen with the answer */
export function remember(a: Omit<Asked, "at">): string {
  const id = randomUUID().slice(0, 12);
  const now = Date.now();
  for (const [k, v] of asked) if (now - v.at > KEEP_MS || asked.size >= KEEP_N) asked.delete(k); else break;
  asked.set(id, { ...a, at: now });
  return id;
}

/** write a reported answer; false when the file is full or cannot be written */
export async function saveReport(id: string, answer: string, reason: string, question: string): Promise<boolean> {
  const a = asked.get(id);
  const line = JSON.stringify({
    at: new Date().toISOString(), id,
    mint: a?.mint ?? null, symbol: a?.symbol ?? null, interval: a?.interval ?? null,
    question: a?.question ?? question, answer, reason: reason || null, data: a?.data ?? null,
  }) + "\n";
  try {
    await mkdir(path.dirname(FILE), { recursive: true });
    const size = await stat(FILE).then((s) => s.size).catch(() => 0);
    if (size + line.length > MAX_BYTES) return false;
    await appendFile(FILE, line, { mode: 0o600 });
    return true;
  } catch { return false; }
}
