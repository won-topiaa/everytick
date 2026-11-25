/**
 * The agent's watch, on the worker: every 20 s, each wallet that turned it on is read the way the screen reads it
 * (its Phoenix account through the web's own route, its Earn positions, Hylo's dollar), and what changed wakes it
 * (features/agent/model/events.ts). An event is kept in the wallet's inbox (shown at the top of the Agent block) and,
 * where the wallet is linked to Telegram, sent there. Nothing is traded: the agent says, the trader signs.
 */
import { wake, type PosLite, type Snapshot } from "@/features/agent/model/events";
import { parseAccount } from "@/features/perps/model/account";
import { earnAccount, earnBook } from "@/features/earn/server/lend/all";
import { post, saveSnap, watched } from "@/features/agent/server/store";
import type { MarketRow } from "@/features/perps/useLive";

// the web serves the account and market routes; on a single-process host (ET_ROLE unset) that is this process
const WEB = process.env.WEB_URL || "http://127.0.0.1:" + (process.env.ET_ROLE ? 3110 : process.env.PORT || 3000);
const EVERY = 20_000;
let started = false;
/** whether a wallet holds Hylo, read at most every 5 minutes (it is an RPC walk; positions change on a trade, not a tick) */
const holdsHylo = new Map<string, { at: number; held: boolean }>();

async function json<T>(path: string): Promise<T | null> {
  try { const r = await fetch(WEB + path, { signal: AbortSignal.timeout(8000) }); return r.ok ? (await r.json() as T) : null; } catch { return null; }
}

async function round() {
  const list = watched();
  if (!list.length) return;
  const mk = await json<{ markets: MarketRow[] }>("/api/live/markets");
  if (!mk?.markets?.length) return;
  const book = await earnBook().catch(() => null);
  const hyUsd = book?.hylo.find((h) => h.symbol === "hyUSD")?.price ?? null;
  const hyloMints = new Set((book?.hylo || []).map((h) => h.id));
  for (const { wallet, snap } of list) {
    const acct = await json<unknown>("/api/live/account?light=1&authority=" + wallet);
    if (!acct) continue;
    const a = parseAccount(acct, mk.markets);
    const positions: PosLite[] = a.positions.filter((p) => p.sub === 0 || p.isolated).map((p) => ({ symbol: p.symbol, side: p.side, size: p.size, mark: p.mark, liq: p.liq }));
    let held = false;
    if (hyUsd != null) {
      const kept = holdsHylo.get(wallet);
      if (kept && Date.now() - kept.at < 300_000) held = kept.held;
      else { held = await earnAccount(wallet).then((e) => e.positions.some((p) => p.kind === "hylo" || hyloMints.has(p.id))).catch(() => kept?.held ?? false); holdsHylo.set(wallet, { at: Date.now(), held }); }
    }
    let prev: Snapshot | null = null;
    try { prev = snap ? JSON.parse(snap) : null; } catch { prev = null; }
    const { events, next } = wake(prev, positions, { held, hyUsd }, Date.now());
    saveSnap(wallet, JSON.stringify(next));
    for (const e of events) {
      if (!post(wallet, e)) continue;
      if (process.env.TG_BOT_TOKEN) {
        const [{ chatsOf }, { say }] = await Promise.all([import("@/features/telegram/server/db"), import("@/features/telegram/server/bot")]);
        for (const chat of chatsOf(wallet)) await say(chat, (e.urgent ? "⚠️ " : "") + e.title + "\n" + e.body).catch(() => undefined);
      }
    }
  }
}

export function startAgentWatch() {
  if (started) return;
  started = true;
  const tick = async () => { try { await round(); } catch (e) { console.warn("[agent-watch] " + String((e as Error)?.message || e).slice(0, 160)); } setTimeout(tick, EVERY); };
  setTimeout(tick, EVERY);
}
