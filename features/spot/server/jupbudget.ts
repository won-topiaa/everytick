/**
 * One Jupiter budget for the whole server.
 *
 * Without a key we are on the public lite API. Its answers carry x-ratelimit-* headers that say what it allows:
 * five requests per ten-second window per IP (measured 2026-11-11), every endpoint in one bucket. Jupiter has
 * marked that host for removal. With JUP_API_KEY (free at portal.jup.ag, set in the server env) requests go to
 * api.jup.ag instead: 60 a minute over a sliding minute.
 *
 * Three kinds of caller share it (see features/spot/model/jupwindow.ts): indexing loops stop first, a visitor's search or token
 * page may go further, and a quote or swap may always use what is left. A 429 pauses everything but trades until
 * the window has passed.
 */
import { shared } from "../../../lib/server/shared";
import { jupAllowed, type JupKind, type JupLimit } from "@/features/spot/model/jupwindow";

export const JUP_KEY = (process.env.JUP_API_KEY || "").trim();
export const JUP_KEYED = JUP_KEY.length > 0;
export const JUP_HOST = JUP_KEYED ? "https://api.jup.ag" : "https://lite-api.jup.ag";
/** The key goes to Jupiter's own hosts only — never to a self-hosted router or any other URL. */
export function jupHeaders(url: string): Record<string, string> {
  let host = "";
  try { host = new URL(url).hostname; } catch { /* not a URL: no key */ }
  return JUP_KEYED && host === "api.jup.ag" ? { "x-api-key": JUP_KEY } : {};
}

// one below what the host allows: our clock and theirs do not start their windows together
export const JUP_LIMIT: JupLimit = JUP_KEYED ? { windowMs: 60_000, all: 56, ask: 50, bg: 38 } : { windowMs: 10_000, all: 4, ask: 3, bg: 2 };

const st = shared("jupBudget", () => ({ calls: [] as number[], pauseUntil: 0 }));

// Discovery has one polling loop. Let it take the next background slot before metadata backfills.
const discovery = shared("jupDiscoveryQueue", () => ({ waiting: 0 }));
export function jupTake(kind: JupKind | "discovery"): boolean {
  if (kind === "bg" && discovery.waiting) return false;
  const now = Date.now();
  st.calls = st.calls.filter((t) => now - t < 60_000);
  if (!jupAllowed(kind === "discovery" ? "bg" : kind, st.calls, now, st.pauseUntil, JUP_LIMIT)) return false;
  st.calls.push(now);
  return true;
}
/** Wait (up to waitMs) for a slot instead of giving up: for loops that would otherwise skip a whole round. */
export async function jupAcquire(kind: JupKind | "discovery", waitMs = 0): Promise<boolean> {
  const until = Date.now() + waitMs;
  if (kind === "discovery") discovery.waiting++;
  try {
    for (;;) {
      if (jupTake(kind)) return true;
      if (Date.now() >= until) return false;
      await new Promise(r => setTimeout(r, 250));
    }
  } finally {
    if (kind === "discovery") discovery.waiting--;
  }
}
export function jupSaw429() { st.pauseUntil = Date.now() + Math.min(20_000, JUP_LIMIT.windowMs); }
export function jupStats() {
  const now = Date.now();
  return { used: st.calls.filter((t) => now - t < 60_000).length, paused: now < st.pauseUntil, keyed: JUP_KEYED, window: st.calls.filter((t) => now - t < JUP_LIMIT.windowMs).length, limit: JUP_LIMIT.all };
}
