import "server-only";
import { live, matchSymbol, type MarketRow } from "./live";
import { ROLE, WEB_URL } from "../../../lib/server/role";
import { shared } from "../../../lib/server/shared";

const CACHE_MS = 2000;
const state = shared("workerMarkets", () => ({
  rows: [] as MarketRow[],
  at: 0,
  inflight: null as Promise<MarketRow[]> | null,
  timer: null as NodeJS.Timeout | null,
}));

function startWorkerPoll() {
  if (ROLE !== "worker" || state.timer) return;
  state.timer = setInterval(() => { void refreshFromWeb(); }, 3000);
  state.timer.unref?.();
}

async function refreshFromWeb(): Promise<MarketRow[]> {
  if (state.inflight) return state.inflight;
  state.inflight = fetch(WEB_URL + "/api/live/markets", { cache: "no-store", signal: AbortSignal.timeout(2500) })
    .then((r) => (r.ok ? r.json() : null))
    .then((j: { markets?: MarketRow[] } | null) => {
      if (Array.isArray(j?.markets) && j.markets.length) {
        state.rows = j.markets;
        state.at = Date.now();
      }
      return state.rows;
    })
    .catch(() => state.rows)
    .finally(() => { state.inflight = null; });
  return state.inflight;
}

/**
 * Current market list for heavy background jobs (whales, liquidation maps).
 * In `worker`, reads from the web process over loopback instead of opening a duplicate Phoenix WebSocket.
 */
export function liveMarkets(): MarketRow[] {
  if (ROLE !== "worker") return live().list();
  startWorkerPoll();
  if (Date.now() - state.at > CACHE_MS) void refreshFromWeb();
  return state.rows;
}

export async function ensureLiveMarkets({ allowStale = true }: { allowStale?: boolean } = {}): Promise<MarketRow[]> {
  if (ROLE !== "worker") return live().list();
  startWorkerPoll();
  if (state.rows.length && Date.now() - state.at <= CACHE_MS) return state.rows;
  const rows = await refreshFromWeb();
  if (!allowStale && Date.now() - state.at > CACHE_MS) throw new Error("Live market data unavailable.");
  return rows;
}

export function matchMarketSymbol(raw: string, rows?: readonly MarketRow[]): string {
  if (ROLE !== "worker") return matchSymbol(raw);
  const want = raw.trim();
  if (!want) return "SOL";
  const list = rows ?? state.rows;
  const exact = list.find((m) => m.symbol === want);
  if (exact) return exact.symbol;
  const lower = want.toLowerCase();
  const ci = list.find((m) => m.symbol.toLowerCase() === lower);
  return ci ? ci.symbol : want;
}
