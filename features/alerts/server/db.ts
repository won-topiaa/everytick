import "server-only";
/**
 * Chart alerts on the server: each belongs to the wallet signed in when it was set (the et_session cookie), and is
 * said to the Telegram chats linked to that wallet. Kept in the bot's SQLite file (features/telegram/server/db.ts):
 * the web process writes them, the primary's worker watches them, both on the same host (WAL).
 *
 * A firing is a row keyed by (rule, bar): the same rule can fire at most once in one bar, whatever restarts or a
 * second watcher do, and a "once" rule is closed in the same transaction that records it.
 */
import { newId, tgdb } from "../../telegram/server/db.ts";
import { ACTIVE_PER_WALLET, ALERTS_PER_WALLET, type ChartRule, type DrawingSource, type RuleSpec, type Status } from "../chartrules.ts";

let ready: unknown = null;
function db() {
  const d = tgdb();
  if (ready === d) return d;
  d.exec(`
    CREATE TABLE IF NOT EXISTS chart_alerts (
      id TEXT PRIMARY KEY, wallet TEXT NOT NULL, spec TEXT NOT NULL, status TEXT NOT NULL,
      created INTEGER NOT NULL, updated INTEGER NOT NULL, armed_at INTEGER NOT NULL,
      last_fired_at INTEGER, fires INTEGER NOT NULL DEFAULT 0, side INTEGER, checked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS chart_alerts_wallet ON chart_alerts(wallet);
    CREATE INDEX IF NOT EXISTS chart_alerts_status ON chart_alerts(status);
    CREATE TABLE IF NOT EXISTS chart_alert_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, rule_id TEXT NOT NULL, wallet TEXT NOT NULL, bar INTEGER NOT NULL,
      at INTEGER NOT NULL, text TEXT NOT NULL, delivery TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      UNIQUE(rule_id, bar)
    );
    CREATE INDEX IF NOT EXISTS chart_alert_events_delivery ON chart_alert_events(delivery);
    CREATE INDEX IF NOT EXISTS chart_alert_events_wallet ON chart_alert_events(wallet, at);
  `);
  ready = d;
  return d;
}

const specOf = (r: RuleSpec): RuleSpec => ({ symbol: r.symbol, interval: r.interval, source: r.source, condition: r.condition, target: r.target, check: r.check, frequency: r.frequency, note: r.note });
const ruleOf = (r: Record<string, unknown>): ChartRule => ({
  ...(JSON.parse(String(r.spec)) as RuleSpec),
  id: String(r.id), wallet: String(r.wallet), status: String(r.status) as Status,
  created: Number(r.created), updated: Number(r.updated), armedAt: Number(r.armed_at),
  lastFiredAt: r.last_fired_at == null ? null : Number(r.last_fired_at), fires: Number(r.fires),
  side: r.side == null ? null : Number(r.side), checkedAt: r.checked_at == null ? null : Number(r.checked_at),
});

export function alertsOf(wallet: string): ChartRule[] {
  return (db().prepare("SELECT * FROM chart_alerts WHERE wallet = ? ORDER BY created").all(wallet) as Record<string, unknown>[]).map(ruleOf);
}
export function alertOf(wallet: string, id: string): ChartRule | null {
  const r = db().prepare("SELECT * FROM chart_alerts WHERE id = ? AND wallet = ?").get(id, wallet) as Record<string, unknown> | undefined;
  return r ? ruleOf(r) : null;
}
export function activeAlerts(): ChartRule[] {
  return (db().prepare("SELECT * FROM chart_alerts WHERE status = 'active'").all() as Record<string, unknown>[]).map(ruleOf);
}

const sameSpec = (a: RuleSpec, b: RuleSpec) => JSON.stringify({ ...specOf(a), note: null }) === JSON.stringify({ ...specOf(b), note: null });

/** Sets a new rule for this wallet, or says why not (too many, or the same one is already set). */
export function createAlert(wallet: string, spec: RuleSpec, now = Date.now()): { ok: true; rule: ChartRule } | { ok: false; error: string } {
  const d = db();
  d.exec("BEGIN IMMEDIATE");
  try {
    const mine = alertsOf(wallet);
    if (mine.length >= ALERTS_PER_WALLET) throw new Error("You have " + ALERTS_PER_WALLET + " chart alerts. Remove one first.");
    if (mine.filter((r) => r.status === "active").length >= ACTIVE_PER_WALLET) throw new Error(ACTIVE_PER_WALLET + " alerts are already on. Pause or remove one first.");
    if (mine.some((r) => (r.status === "active" || r.status === "paused") && sameSpec(r, spec))) throw new Error("You already have this alert.");
    const id = newId(9);
    d.prepare("INSERT INTO chart_alerts (id, wallet, spec, status, created, updated, armed_at) VALUES (?, ?, ?, 'active', ?, ?, ?)")
      .run(id, wallet, JSON.stringify(specOf(spec)), now, now, now);
    d.exec("COMMIT");
    return { ok: true, rule: alertOf(wallet, id)! };
  } catch (e) {
    d.exec("ROLLBACK");
    return { ok: false, error: String((e as Error).message) };
  }
}

/** Pause or resume one of this wallet's rules. Resuming arms it again: nothing seen before now fires. */
export function setAlertStatus(wallet: string, id: string, status: "active" | "paused", now = Date.now()): ChartRule | null | "full" {
  const d = db();
  const r = alertOf(wallet, id);
  if (!r) return null;
  if (status === "active" && r.status !== "active" && alertsOf(wallet).filter((x) => x.status === "active").length >= ACTIVE_PER_WALLET) return "full";
  if (status === "active") d.prepare("UPDATE chart_alerts SET status = 'active', updated = ?, armed_at = ?, side = NULL, checked_at = NULL WHERE id = ? AND wallet = ?").run(now, now, id, wallet);
  else d.prepare("UPDATE chart_alerts SET status = 'paused', updated = ? WHERE id = ? AND wallet = ?").run(now, id, wallet);
  return alertOf(wallet, id);
}

/** Moves a drawing rule to the line as it is drawn now (the same drawing), armed again. */
export function moveAlertDrawing(wallet: string, id: string, source: DrawingSource, now = Date.now()): ChartRule | null | "full" {
  const r = alertOf(wallet, id);
  if (!r || r.source.kind !== "drawing" || r.source.drawingId !== source.drawingId || r.source.type !== source.type) return null;
  if (r.status === "ended" && alertsOf(wallet).filter(x => x.status === "active").length >= ACTIVE_PER_WALLET) return "full";
  db().prepare("UPDATE chart_alerts SET spec = ?, updated = ?, armed_at = ?, side = NULL, checked_at = NULL, status = CASE WHEN status = 'ended' THEN 'active' ELSE status END WHERE id = ? AND wallet = ?")
    .run(JSON.stringify(specOf({ ...r, source })), now, now, id, wallet);
  return alertOf(wallet, id);
}

export function deleteAlert(wallet: string, id: string): boolean {
  const d = db();
  const n = d.prepare("DELETE FROM chart_alerts WHERE id = ? AND wallet = ?").run(id, wallet).changes;
  if (n) d.prepare("DELETE FROM chart_alert_events WHERE rule_id = ? AND delivery = 'pending'").run(id);
  return n > 0;
}

/** Remembers which side of the line the live price was on. */
export function noteSide(id: string, side: number | null, now = Date.now()) {
  db().prepare("UPDATE chart_alerts SET side = ?, checked_at = ? WHERE id = ? AND status = 'active'").run(side, now, id);
}
export function endAlert(id: string, now = Date.now()) {
  db().prepare("UPDATE chart_alerts SET status = 'ended', updated = ? WHERE id = ? AND status = 'active'").run(now, id);
}

/**
 * Records one firing of an active rule in a bar. False when it was already recorded for that bar, or the rule is
 * no longer active (paused, removed or fired once in the meantime): then nothing is said.
 */
export function recordFire(rule: ChartRule, bar: number, text: string, side: number | null = null, now = Date.now()): boolean {
  const d = db();
  d.exec("BEGIN IMMEDIATE");
  try {
    const live = !!d.prepare("SELECT 1 FROM chart_alerts WHERE id = ? AND status = 'active'").get(rule.id);
    const inserted = live && d.prepare("INSERT OR IGNORE INTO chart_alert_events (rule_id, wallet, bar, at, text) VALUES (?, ?, ?, ?, ?)").run(rule.id, rule.wallet, bar, now, text).changes === 1;
    if (inserted) {
      d.prepare(`UPDATE chart_alerts SET fires = fires + 1, last_fired_at = ?, updated = ?, side = COALESCE(?, side), checked_at = ?,
        status = CASE WHEN ? = 'once' THEN 'triggered' ELSE status END WHERE id = ?`).run(now, now, side, now, rule.frequency, rule.id);
    } else if (live && side != null) d.prepare("UPDATE chart_alerts SET side = ?, checked_at = ? WHERE id = ?").run(side, now, rule.id);
    d.exec("COMMIT");
    return inserted;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}

export interface AlertEvent { id: number; ruleId: string; wallet: string; bar: number; at: number; text: string; delivery: string; attempts: number }
const eventOf = (r: Record<string, unknown>): AlertEvent => ({ id: Number(r.id), ruleId: String(r.rule_id), wallet: String(r.wallet), bar: Number(r.bar), at: Number(r.at), text: String(r.text), delivery: String(r.delivery), attempts: Number(r.attempts) });
export function pendingEvents(limit = 200): AlertEvent[] {
  return (db().prepare("SELECT * FROM chart_alert_events WHERE delivery = 'pending' ORDER BY id LIMIT ?").all(limit) as Record<string, unknown>[]).map(eventOf);
}
export function eventsOf(wallet: string, limit = 30): AlertEvent[] {
  return (db().prepare("SELECT * FROM chart_alert_events WHERE wallet = ? ORDER BY id DESC LIMIT ?").all(wallet, limit) as Record<string, unknown>[]).map(eventOf);
}
/** sent; no_telegram (no chat is linked to the wallet); failed (gave up); or retry: still pending, one more attempt */
export function markDelivery(ids: number[], delivery: "sent" | "no_telegram" | "failed" | "retry") {
  const d = db();
  for (const id of ids) {
    if (delivery === "retry") d.prepare("UPDATE chart_alert_events SET attempts = attempts + 1 WHERE id = ? AND delivery = 'pending'").run(id);
    else d.prepare("UPDATE chart_alert_events SET delivery = ?, attempts = attempts + 1 WHERE id = ? AND delivery = 'pending'").run(delivery, id);
  }
}
/** Firings are kept a month for the list, then dropped. */
export function pruneEvents(now = Date.now()) { db().prepare("DELETE FROM chart_alert_events WHERE at < ? AND delivery != 'pending'").run(now - 30 * 86_400_000); }
