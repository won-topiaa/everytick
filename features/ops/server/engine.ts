/**
 * The ops engine, one reading: every check (../model/checks.ts), grouped into incidents with their cause
 * (../model/graph.ts), the change each most likely came from (../model/changes.ts), and what the watchdog may do
 * about it by itself (../model/heal.ts). Served at /api/ops to operators and the watchdog.
 */
import "server-only";
import { matchesSecret } from "@/lib/server/secret";
import fs from "node:fs";
import { snapshot } from "@/features/ops/server/snapshot";
import { evaluate, summary } from "@/features/ops/model/checks";
import { diagnose } from "@/features/ops/model/graph";
import { suspect } from "@/features/ops/model/changes";
import { plan } from "@/features/ops/model/heal";

// When each incident (by its cause) was first seen, kept while it lasts — and kept on disk: the web process is
// restarted by deploys and by the watchdog's own repairs, and an incident that began before a restart began then.
// Held only in memory, every warning after a deploy looked new and the deploy became its suspect (seen on the first
// reading after release 20261116052715: "1 failed mail" blamed on the release made 2 minutes earlier).
const STATE = process.env.OPS_STATE || "/var/lib/everytick/ops-since.json";
const g = globalThis as unknown as { __etOpsSince?: Map<string, number> };
const since = (g.__etOpsSince ??= (() => { try { return new Map(Object.entries(JSON.parse(fs.readFileSync(STATE, "utf8")) as Record<string, number>).filter(([, v]) => Number.isFinite(v))); } catch { return new Map<string, number>(); } })());
const keep = () => { try { fs.writeFileSync(STATE + ".tmp", JSON.stringify(Object.fromEntries(since))); fs.renameSync(STATE + ".tmp", STATE); } catch { /* not writable here: memory only */ } };

export async function reading() {
  const s = await snapshot();
  const checks = evaluate(s);
  const now = Date.now();
  const found = diagnose(checks);
  const before = JSON.stringify([...since]);
  for (const k of [...since.keys()]) if (!found.some((i) => i.cause === k)) since.delete(k);
  const incidents = found.map((i) => {
    if (!since.has(i.cause)) since.set(i.cause, now);
    const at = since.get(i.cause)!;
    return { ...i, since: at, suspect: i.theirs ? null : suspect([i.cause, ...i.follows.map((f) => f.part)], at, s.changes) };
  });
  if (JSON.stringify([...since]) !== before) keep();
  const actions = plan({ now, incidents, repairs: s.changes.filter((c) => c.kind === "repair"), canRollback: s.canRollback, autoRollback: process.env.AUTO_ROLLBACK !== "0" });
  return {
    ...summary(checks), at: s.at, release: s.release, primary: s.primary,
    incidents: incidents.map((i) => ({ cause: i.cause, name: i.name, status: i.status, text: i.text, since: i.since, theirs: i.theirs, follows: i.follows.map((f) => f.part), loses: i.loses, first: i.first, undo: i.undo, suspect: i.suspect })),
    plan: actions,
    changes: s.changes.slice(0, 12),
    checks,
  };
}

/** the operator key: OPS_KEY, or the alpha secret */
export function opsAllowed(req: Request): boolean {
  const key = (process.env.OPS_KEY || process.env.ALPHA_SECRET || "").trim(), got = req.headers.get("x-ops-key") || "";
  return key.length >= 32 && matchesSecret(got, key);
}
