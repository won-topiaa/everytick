/**
 * First-paint payloads for server-rendered pages (/home, /tokens, /stocks).
 *
 * Rule: a render only READS what the running server already holds in memory. It never starts a hub, never
 * waits on a network call and never fetches — pages are regenerated every 2 s in the background (ISR), and
 * a render that touched live I/O would both slow that down and make Next treat the page as uncacheable.
 * Anything missing simply is not in the payload; the client polls for it.
 */
import { peekLive } from "../../perps/server/live";
import { pulse, trendingTokens } from "../../spot/server/tokens";
import type { WhaleWatch } from "../../perps/server/whales";
import { peek, shared } from "../../../lib/server/shared";
import { ROLE, WORKER_URL } from "../../../lib/server/role";

const strip = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
type PulseData = ReturnType<typeof pulse>;
type TrendData = ReturnType<typeof trendingTokens>;

export function marketsInitial() {
  try {
    const hub = peekLive();
    if (!hub || !hub.ready) return {};
    const markets = hub.list();
    const sp = peek<{ rows: Map<string, number[]> }>("sparks");
    return markets.length ? { markets: strip(markets), sparks: sp ? Object.fromEntries(sp.rows) : {} } : {};
  } catch { return {}; }
}

/**
 * web role: the token board lives in the worker process. A timer started at boot (instrumentation) keeps the
 * last answer here; renders read it.
 */
const mirror = shared("pulseMirror", () => ({ at: 0, v: null as PulseData | null, timer: null as NodeJS.Timeout | null }));
export function startPulseMirror() {
  if (mirror.timer || ROLE !== "web") return;
  const load = () => fetch(WORKER_URL + "/api/tokens/pulse", { cache: "no-store", signal: AbortSignal.timeout(1500) }).then((r) => (r.ok ? r.json() : null))
    .then((j) => { if (j?.fresh) { mirror.v = j as PulseData; mirror.at = Date.now(); } }).catch(() => undefined);
  void load();
  mirror.timer = setInterval(load, 1000);
  startTrendMirror();
}
/**
 * The Spot page opens on the most traded tokens, so that list is what its first paint needs. Same arrangement as
 * the board: the worker holds it, a timer keeps the last answer here (every 20 s: the list changes slowly).
 */
const trendMirror = shared("trendMirror", () => ({ at: 0, v: null as TrendData | null, timer: null as NodeJS.Timeout | null }));
function startTrendMirror() {
  if (trendMirror.timer || ROLE !== "web") return;
  const load = () => fetch(WORKER_URL + "/api/tokens/trending", { cache: "no-store", signal: AbortSignal.timeout(2500) }).then((r) => (r.ok ? r.json() : null))
    .then((j) => { if (Array.isArray(j?.traded)) { trendMirror.v = j as TrendData; trendMirror.at = Date.now(); } }).catch(() => undefined);
  void load();
  trendMirror.timer = setInterval(load, 20_000);
}
function trendData(): TrendData | null {
  if (ROLE === "web") return trendMirror.v && Date.now() - trendMirror.at < 120_000 ? trendMirror.v : null;
  return peek("tokensStarted") ? trendingTokens() : null;
}
function pulseData(): PulseData | null {
  if (ROLE === "web") return mirror.v && Date.now() - mirror.at < 30_000 ? mirror.v : null;
  // single-process mode: only once the registry is running (never start it from a render)
  return peek("tokensStarted") ? pulse() : null;
}

export function tokensInitial() {
  try { const p = pulseData(); return p ? { pulse: strip(p) } : {}; } catch { return {}; }
}
/**
 * The Spot page's first paint: the list it opens on (the forty most traded, with the count of verified tokens for
 * the tab's label). The launch board is not sent: it is drawn only when its tab is chosen, and it is then read live.
 */
export function spotInitial() {
  try { const t = trendData(); return t ? { trending: strip({ time: t.time, traded: t.traded, verifiedTotal: (t as { verifiedTotal?: number }).verifiedTotal }) } : {}; } catch { return {}; }
}

/** Home shows six hot tokens and six graduations: send only the rows that can appear there. */
function slimPulse(p: PulseData) {
  const byVol = <T extends { vol5m: number }>(rows: T[]) => [...rows].sort((a, b) => b.vol5m - a.vol5m).slice(0, 10);
  const migrated = [...new Map([...p.migrated.slice(0, 6), ...byVol(p.migrated)].map((t) => [t.mint, t])).values()];
  return { ...p, fresh: byVol(p.fresh), stretch: byVol(p.stretch), migrated };
}

const whalesMirror = shared("whalesMirror", () => ({ at: 0, v: null as unknown, timer: null as NodeJS.Timeout | null }));
export function startWhalesMirror() {
  if (whalesMirror.timer || ROLE !== "web") return;
  const load = () => fetch(WORKER_URL + "/api/whales", { cache: "no-store", signal: AbortSignal.timeout(3000) })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => { if (j && Array.isArray(j.positions)) { whalesMirror.v = j; whalesMirror.at = Date.now(); } })
    .catch(() => undefined);
  void load();
  whalesMirror.timer = setInterval(load, 15_000);
  whalesMirror.timer.unref?.();
}

export function homeInitial() {
  const m = marketsInitial(), t0 = tokensInitial();
  const t = t0.pulse ? { pulse: slimPulse(t0.pulse) } : {};
  let w: unknown = null;
  if (ROLE === "web") {
    w = whalesMirror.v && Date.now() - whalesMirror.at < 120_000 ? strip(whalesMirror.v) : null;
  } else {
    try { const ww = peek<WhaleWatch>("whaleWatch"); w = ww ? strip(ww.view(null)) : null; } catch { w = null; }
  }
  return { ...m, ...t, whales: w };
}
