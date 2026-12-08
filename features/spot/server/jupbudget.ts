/**
 * Multi-EIP Jupiter rate-limit budget for the whole server.
 *
 * Without JUP_API_KEY we use lite-api.jup.ag, which enforces ~5 req / 10 s PER SOURCE IP.
 * With RPC_SOURCE_IPS configured (3 clean secondary Elastic IPs on et-node):
 *   - "bg" / "discovery" / "ask" stay pinned to the primary IP ("") so background indexing loops
 *     NEVER touch or exhaust the live trading EIPs.
 *   - "trade" (Spot Swap quotes, Swap tx builds, Spot Limit orders) rotates across the 3 dedicated
 *     clean EIPs FIRST (each with its own independent 4 req / 10 s bucket = 12 dedicated trade
 *     req / 10 s), plus primary fallback = 16 req / 10 s total — 4x capacity with 100% isolation.
 *   - On HTTP 429 from one IP, only that IP pauses and jupFetch immediately fails over to the next
 *     clean IP with zero user-facing delay.
 */
import { shared } from "../../../lib/server/shared";
import { jupAllowed, type JupKind, type JupLimit } from "@/features/spot/model/jupwindow";
import { boundRequest, cleanEgressIps } from "../../../lib/server/egress";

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
export const JUP_LIMIT: JupLimit = JUP_KEYED
  ? { windowMs: 60_000, all: 56, ask: 50, bg: 38 }
  : { windowMs: 10_000, all: 4, ask: 3, bg: 2 };

interface Bucket { calls: number[]; pauseUntil: number }
interface BudgetState {
  byIp: Map<string, Bucket>;
  tradeCursor: number;
}

const st = shared<BudgetState>("jupBudgetV2", () => ({
  byIp: new Map(),
  tradeCursor: 0,
}));

function bucket(ip: string): Bucket {
  const k = ip || "";
  let b = st.byIp.get(k);
  if (!b) { b = { calls: [], pauseUntil: 0 }; st.byIp.set(k, b); }
  return b;
}

// Discovery has one polling loop. Let it take the next background slot before metadata backfills.
const discovery = shared("jupDiscoveryQueue", () => ({ waiting: 0 }));

function takeOnIp(ip: string, kind: JupKind | "discovery"): boolean {
  if (kind === "bg" && discovery.waiting) return false;
  const b = bucket(ip);
  const now = Date.now();
  b.calls = b.calls.filter((t) => now - t < 60_000);
  if (!jupAllowed(kind === "discovery" ? "bg" : kind, b.calls, now, b.pauseUntil, JUP_LIMIT)) return false;
  b.calls.push(now);
  return true;
}

function tradePool(): string[] {
  const clean = cleanEgressIps();
  if (!clean.length) return [""];
  const n = clean.length;
  const start = st.tradeCursor % n;
  st.tradeCursor = (st.tradeCursor + 1) % n;
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(clean[(start + i) % n]);
  out.push("");
  return out;
}

export function jupTake(kind: JupKind | "discovery"): boolean {
  if (kind === "trade") {
    for (const ip of tradePool()) {
      if (takeOnIp(ip, "trade")) return true;
    }
    return false;
  }
  return takeOnIp("", kind);
}

/** Wait (up to waitMs) for a slot instead of giving up: for loops that would otherwise skip a whole round. */
export async function jupAcquire(kind: JupKind | "discovery", waitMs = 0): Promise<boolean> {
  const until = Date.now() + waitMs;
  if (kind === "discovery") discovery.waiting++;
  try {
    for (;;) {
      if (jupTake(kind)) return true;
      if (Date.now() >= until) return false;
      await new Promise((r) => setTimeout(r, 250));
    }
  } finally {
    if (kind === "discovery") discovery.waiting--;
  }
}

export function jupSaw429(ip = "") {
  const b = bucket(ip);
  b.pauseUntil = Date.now() + Math.min(15_000, JUP_LIMIT.windowMs);
}

function toHeadersRecord(h?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h) return out;
  if (h instanceof Headers) { h.forEach((v, k) => { out[k] = v; }); return out; }
  if (Array.isArray(h)) { for (const [k, v] of h) out[k] = v; return out; }
  for (const [k, v] of Object.entries(h)) if (v != null) out[k] = String(v);
  return out;
}

/**
 * Multi-EIP Jupiter fetch for live user trading ("trade"):
 * Picks a clean secondary EIP with open budget, fails over immediately to the next EIP on 429,
 * and waits briefly (up to maxWaitMs) before ever failing with busy.
 */
export async function jupTradeFetch(
  url: string,
  init: { method?: string; headers?: HeadersInit; body?: string } = {},
  timeoutMs = 10_000,
  maxWaitMs = 1200,
): Promise<Response> {
  const headers = { ...toHeadersRecord(init.headers), ...jupHeaders(url) };
  const deadline = Date.now() + maxWaitMs;
  let lastStatus = 429;
  let lastText = '{"error":"rate_limited"}';
  const tried429 = new Set<string>();

  for (;;) {
    const pool = tradePool();
    let attempted = false;
    for (const ip of pool) {
      if (tried429.has(ip)) continue;
      if (!takeOnIp(ip, "trade")) continue;
      attempted = true;
      try {
        const raw = await boundRequest(ip, url, { method: init.method, headers, body: init.body }, timeoutMs);
        if (raw.status === 429) {
          jupSaw429(ip);
          tried429.add(ip);
          lastStatus = 429;
          lastText = raw.text;
          continue;
        }
        const respHeaders = new Headers();
        if (raw.headers["content-type"]) respHeaders.set("content-type", raw.headers["content-type"]);
        return new Response(raw.text, { status: raw.status || 503, headers: respHeaders });
      } catch (e) {
        jupSaw429(ip);
        tried429.add(ip);
        lastStatus = 503;
        lastText = String((e as Error)?.message || e);
      }
    }
    if (Date.now() >= deadline) break;
    if (!attempted || tried429.size >= pool.length) {
      await new Promise((r) => setTimeout(r, 200));
      if (tried429.size >= pool.length) tried429.clear();
    }
  }
  return new Response(lastText, { status: lastStatus, headers: { "content-type": "application/json" } });
}

export function jupStats() {
  const now = Date.now();
  const clean = cleanEgressIps();
  const allIps = ["", ...clean];
  let used = 0, window = 0, pausedCount = 0;
  for (const ip of allIps) {
    const b = st.byIp.get(ip);
    if (!b) continue;
    used += b.calls.filter((t) => now - t < 60_000).length;
    window += b.calls.filter((t) => now - t < JUP_LIMIT.windowMs).length;
    if (now < b.pauseUntil) pausedCount++;
  }
  return {
    used,
    paused: pausedCount >= allIps.length,
    keyed: JUP_KEYED,
    window,
    limit: JUP_LIMIT.all * allIps.length,
    cleanIps: clean.length,
  };
}
