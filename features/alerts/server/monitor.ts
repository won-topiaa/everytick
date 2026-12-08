import "server-only";
/**
 * The watcher for chart alerts: on the primary's worker (or the one process in dev), every 15 s, whether or not a
 * browser is open. Each market and interval with an alert on is read once a pass, from the same candles the
 * chart draws (/api/live/candles), every rule is checked against them (features/alerts/chartrules.ts), firings are
 * recorded once per rule and bar (./db.ts), then said on Telegram (../notify.ts).
 */
import { evaluate, fireText, type Candle, type ChartRule } from "../chartrules.ts";
import { activeAlerts, endAlert, markDelivery, noteSide, pendingEvents, pruneEvents, recordFire } from "./db.ts";
import { deliver, type DeliverDeps } from "../notify.ts";

const EVERY_MS = 15_000;

export interface PassDeps {
  rules: () => ChartRule[];
  candles: (symbol: string, interval: number) => Promise<Candle[] | null>;
  now: () => number;
}

/** One look at every rule that is on; returns how many fired. A market that cannot be read is skipped this pass. */
export async function checkPass(deps: PassDeps): Promise<number> {
  const groups = new Map<string, ChartRule[]>();
  for (const r of deps.rules()) groups.set(r.symbol + ":" + r.interval, [...(groups.get(r.symbol + ":" + r.interval) || []), r]);
  let fired = 0;
  for (const list of groups.values()) {
    const candles = await deps.candles(list[0].symbol, list[0].interval).catch(() => null);
    if (!candles?.length) continue;
    const now = deps.now();
    for (const rule of list) {
      try {
        const e = evaluate(rule, candles, now);
        if (e.kind === "ended") endAlert(rule.id, now);
        else if (e.kind === "fire") { if (recordFire(rule, e.bar, fireText(rule, e), e.side ?? null, now)) fired++; }
        else if (rule.check === "live") noteSide(rule.id, e.side ?? null, now);
      } catch (err) {
        console.error("[chart alerts] rule " + rule.id + ": " + String((err as Error)?.message || err));
      }
    }
  }
  return fired;
}

async function readCandles(base: string, symbol: string, interval: number): Promise<Candle[] | null> {
  const r = await fetch(base + "/api/live/candles?rows=1&symbol=" + encodeURIComponent(symbol) + "&interval=" + interval, { cache: "no-store", signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!r?.ok) return null;
  const j = (await r.json().catch(() => null)) as { symbol?: string; candles?: Candle[] } | null;
  // the route answers with its own default market for one it does not know: never check a rule on another market
  if (!j || j.symbol !== symbol || !Array.isArray(j.candles)) return null;
  return j.candles.filter((c) => Number.isFinite(c?.time) && Number.isFinite(c?.close) && c.close > 0);
}

export interface AlertPassDeps extends Omit<DeliverDeps, "mark"> {
  candles: PassDeps["candles"];
  now: () => number;
}

/** One whole pass, as the worker runs it: check every rule that is on, then say what is pending. */
export async function alertPass(deps: AlertPassDeps): Promise<{ fired: number; told: number }> {
  const fired = await checkPass({ rules: activeAlerts, candles: deps.candles, now: deps.now });
  const pending = pendingEvents();
  const told = pending.length ? await deliver(pending, { ...deps, mark: markDelivery }) : 0;
  return { fired, told };
}

let started = false;
export function startChartAlerts() {
  if (started) return;
  started = true;
  let running = false, pruned = 0;
  const pass = async () => {
    if (running) return;
    running = true;
    try {
      const { ROLE, WEB_URL } = await import("../../../lib/server/role.ts");
      const base = ROLE === "worker" ? WEB_URL : "http://127.0.0.1:" + (process.env.PORT || 3000);
      const [{ say }, { chatsOf }] = await Promise.all([import("../../telegram/server/bot"), import("../../telegram/server/db.ts")]);
      await alertPass({
        candles: (s, i) => readCandles(base, s, i), now: Date.now, chatsOf, say,
        telegram: !!(process.env.TG_BOT_TOKEN || "").trim(),
        site: (process.env.PUBLIC_URL || "https://everytick.xyz").replace(/\/$/, ""),
      });
      if (Date.now() - pruned > 3_600_000) { pruneEvents(); pruned = Date.now(); }
    } catch (err) {
      console.error("[chart alerts] " + String((err as Error)?.message || err));
    } finally {
      running = false;
    }
  };
  setInterval(pass, EVERY_MS).unref?.();
  setTimeout(pass, 5000).unref?.();
}
