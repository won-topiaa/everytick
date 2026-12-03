// Server-only JSON-RPC client for the Helius endpoint (HELIUS_RPC). The URL carries an API key: it never leaves the server
// and is never logged.
import "server-only";
import { Buffer } from "buffer";
import https from "node:https";
import { boundLocalIpv4Set } from "./egress";
import { Horizons, Pacer, isOurs, historyIsApart, historyLanes, isArchive, listAcross, pickRpcPrimary, sourceAddresses, txAcross, type Ask, type Asked } from "@/lib/rpclanes";
/** the `maxSupportedTransactionVersion` to send with every getTransaction: see features/spot/model/tapeparse.ts for why not 0 */
export { ANY_TX_VERSION } from "@/features/spot/model/tapeparse";

export function heliusUrl(): string {
  const u = process.env.HELIUS_RPC;
  if (!u) throw new Error("HELIUS_RPC is not set");
  return u.trim();
}
export function heliusWsUrl(): string {
  return process.env.HELIUS_WS?.trim() || heliusUrl().replace(/^http/, "ws");
}
/** Redact anything that looks like an api key from error text before it can reach a log or a client. */
export const redact = (s: string) => s.replace(/api[-_]?key=[^&\s"']+/gi, "api-key=REDACTED");

/**
 * Endpoints in order of preference: HELIUS_RPC if set, then every SOLANA_RPC entry (comma separated),
 * then public mainnet. Calls move to the next one on network errors and 429s and stay with whichever
 * last answered.
 */
export function rpcUrls(): string[] {
  const list = [process.env.HELIUS_RPC, ...(process.env.SOLANA_RPC || "").split(",")].map((x) => (x || "").trim()).filter(Boolean);
  return list.length ? [...new Set(list)] : ["https://api.mainnet.solana.com"];
}
let preferred = 0;

/**
 * Health: every endpoint is probed with getHealth every 2 s. A node that is restarting, catching up or
 * more than a few slots behind answers an error and drops to the back of the list until it is healthy
 * again, so the terminal never builds transactions on a stale blockhash or shows stale accounts.
 */
interface Health { ok: boolean; at: number; behind: number | null; ms: number }
const health = (globalThis as unknown as { __etRpcHealth?: Map<string, Health> }).__etRpcHealth ??= new Map();
async function probe(url: string) {
  const t = Date.now();
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"getHealth"}', cache: "no-store", signal: AbortSignal.timeout(1500) });
    const j = await r.json().catch(() => null);
    const behind = j?.error?.data?.numSlotsBehind ?? null;
    health.set(url, { ok: r.ok && j?.result === "ok", at: Date.now(), behind, ms: Date.now() - t });
  } catch { health.set(url, { ok: false, at: Date.now(), behind: null, ms: Date.now() - t }); }
}
const g = globalThis as unknown as { __etRpcProbe?: NodeJS.Timeout };
/**
 * Started at boot (instrumentation) and by the first RPC call — never at import time: a module imported
 * during a page render would run its fetches inside that render and make the page uncacheable.
 */
export function startRpcProbe() {
  if (g.__etRpcProbe) return;
  g.__etRpcProbe = setInterval(() => { for (const u of rpcUrls()) void probe(u); }, 2000);
  g.__etRpcProbe.unref?.();
  for (const u of rpcUrls()) void probe(u);
}
export function rpcHealth() { return rpcUrls().map((u, i) => ({ i, local: /127\.0\.0\.1|localhost/.test(u), ...(health.get(u) || { ok: null, at: 0, behind: null, ms: null }) })); }
/** configured order, healthy endpoints first (unknown counts as healthy until probed) */
function ordered(urls: string[]) {
  const good = urls.filter((u) => health.get(u)?.ok !== false);
  const bad = urls.filter((u) => health.get(u)?.ok === false);
  return [...good, ...bad];
}

/**
 * Our own node keeps no token-owner index (it would cost tens of GB of RAM), so it refuses wallet-holdings
 * style queries with -32010. Those methods are remembered per endpoint and go straight to the next one —
 * the public endpoint is always the last resort for them, so a wallet's balances never fail to load.
 */
const PUBLIC_RPC = "https://api.mainnet.solana.com";
const refused = (globalThis as unknown as { __etRpcRefused?: Set<string> }).__etRpcRefused ??= new Set<string>();
const isRefusal = (err: { code?: number; message?: string } | null | undefined) => !!err && (err.code === -32010 || /excluded from account secondary indexes|unavailable for key|indexed requests require a personal token/i.test(err.message || ""));

async function post(body: string, timeoutMs: number, method?: string, skip?: Set<string>): Promise<{ res: Response; url: string }> {
  startRpcProbe();
  const configured = rpcUrls();
  // The uncredentialed PublicNode URL does not serve indexed token-owner queries.
  // Preserve it for the other methods the operator configured it for.
  const all = ordered(method === "getTokenAccountsByOwner" ? configured.filter(endpoint => {
    const u = new URL(endpoint);
    return !(u.hostname === "solana-rpc.publicnode.com" && u.pathname === "/" && !u.search);
  }) : configured);
  const urls = method ? all.filter((u) => !refused.has(method + " " + u) && !skip?.has(u)) : all;
  // the public endpoint under either name (mainnet / mainnet-beta) counts as already there
  if (method && !urls.some((u) => u === PUBLIC_RPC || u === "https://api.mainnet-beta.solana.com") && !skip?.has(PUBLIC_RPC) && urls.length < all.length) urls.push(PUBLIC_RPC);
  if (!urls.length) throw new Error("rpc unavailable: no endpoint serves " + method);
  let last: unknown = null;
  // reclaim primary local ~1ms RPC once probed healthy; otherwise stick with the last healthy endpoint
  preferred = pickRpcPrimary(configured, preferred, (u) => health.get(u)?.ok);
  const start = Math.max(0, urls.indexOf(all[Math.min(preferred, all.length - 1)]));
  const order = health.get(urls[start])?.ok === false ? urls : [urls[start], ...urls.filter((_, i) => i !== start)];
  for (const url of order) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 429 || res.status >= 500) { last = new Error("HTTP " + res.status); continue; }
      if (urls.length === all.length && all.includes(url)) preferred = all.indexOf(url);
      return { res, url };
    } catch (e) { last = e; }
  }
  throw new Error("rpc unavailable: " + redact(String((last as Error)?.message ?? last)));
}

/** Fire a raw sendTransaction at every healthy endpoint at once (same signature: the chain lands it once). */
export function broadcast(b64: string): Promise<number> {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [b64, { encoding: "base64", skipPreflight: true, maxRetries: 0 }] });
  const urls = ordered(rpcUrls()).filter((u) => health.get(u)?.ok !== false);
  return Promise.allSettled(urls.map((u) => fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(3000) }).then((r) => { if (!r.ok) throw new Error(String(r.status)); })))
    .then((rs) => rs.filter((r) => r.status === "fulfilled").length);
}

let idc = 1;
export async function rpc<T = any>(method: string, params: unknown[] = [], timeoutMs = 10_000): Promise<T> {
  const body = JSON.stringify({ jsonrpc: "2.0", id: idc++, method, params });
  const skip = new Set<string>();
  for (let hop = 0; hop < 4; hop++) {
    const { res, url } = await post(body, timeoutMs, method, skip);
    const j = await res.json().catch(() => null);
    if (!j) throw new Error(`rpc ${method}: HTTP ${res.status}`);
    if (j.error) {
      if (j.error.code === -32602 && /request blocked/i.test(j.error.message || "")) { skip.add(url); continue; }
      if (isRefusal(j.error)) { refused.add(method + " " + url); skip.add(url); continue; }
      throw new Error(`rpc ${method}: ${redact(JSON.stringify(j.error))}`);
    }
    return j.result as T;
  }
  throw new Error(`rpc ${method}: no endpoint serves this query`);
}
/**
 * History: what our own node no longer keeps (it holds a few hours of transactions). The rules are in
 * lib/rpclanes.ts: the lanes are asked in turn, each for what the ones before it did not have, and only the
 * archive's "nothing" is final. Here they are given the network: a pause between calls to the public endpoint
 * (it meters callers), a short rest for a lane that failed, and counts for the health report.
 */
const setAside = () => (process.env.INTEL_RPC || "").split(",").map((x) => x.trim()).filter(Boolean);
const lanesForHistory = () => historyLanes(setAside(), rpcUrls());
const hist = (globalThis as unknown as { __etRpcHist?: { stats: Map<string, { asked: number; had: number; none: number; failed: number; ms: number }>; resting: Map<string, number>; horizons: Horizons; pacer: Pacer | null; pacerKey: string; agents: Map<string, https.Agent> } }).__etRpcHist ??= { stats: new Map(), resting: new Map(), horizons: new Horizons(), pacer: null, pacerKey: "", agents: new Map() };
/** between two calls to the public endpoint from one address: under its allowance of about 40 in 10 s */
const PUBLIC_GAP_MS = 300;
/**
 * The ways to the public endpoint: one per address in RPC_SOURCE_IPS (addresses this machine owns, each with its
 * own allowance at the endpoint), or the machine's default address when none is set.
 */
function archivePacer(): Pacer {
  const local = boundLocalIpv4Set();
  const valid = sourceAddresses(process.env.RPC_SOURCE_IPS || "").filter((ip) => ip === "" || local.has(ip));
  const addrs = valid.length ? valid : [""];
  const key = addrs.join(",");
  if (!hist.pacer || hist.pacerKey !== key) { hist.pacer = new Pacer(addrs, PUBLIC_GAP_MS); hist.pacerKey = key; }
  return hist.pacer;
}
/** A POST from one of this machine's addresses ("" = the default one). */
function postFrom(source: string, url: string, body: string, timeoutMs: number): Promise<{ status: number; text: string }> {
  if (!source) return fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) }).then(async (r) => ({ status: r.status, text: await r.text() }));
  let agent = hist.agents.get(source);
  if (!agent) hist.agents.set(source, agent = new https.Agent({ keepAlive: true, maxSockets: 4, localAddress: source }));
  return new Promise((ok, fail) => {
    const u = new URL(url);
    const req = https.request({ method: "POST", hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, agent, localAddress: source, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) }, timeout: timeoutMs }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => ok({ status: res.statusCode || 0, text: Buffer.concat(parts).toString("utf8") }));
      res.on("error", fail);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", fail);
    req.end(body);
  });
}
const laneStat = (url: string) => { let st = hist.stats.get(url); if (!st) hist.stats.set(url, st = { asked: 0, had: 0, none: 0, failed: 0, ms: 0 }); return st; };
// A lane that failed rests a few seconds and is passed over meanwhile. Not the archive: it has the last word, so a
// call to it waits its turn (and tries the machine's other addresses) instead of failing, within the caller's own time.
const usableLane = (url: string) => isArchive(url) || (hist.resting.get(url) || 0) <= Date.now();
const askHistory = (timeoutMs: number): Ask => async <T,>(url: string, method: string, params: unknown[]): Promise<Asked<T>> => {
  const st = laneStat(url), body = JSON.stringify({ jsonrpc: "2.0", id: idc++, method, params });
  const pacer = isArchive(url) ? archivePacer() : null, tried: string[] = [];
  for (;;) {
    let source = "";
    if (pacer) {
      const turn = pacer.take(Date.now(), tried);
      if (!turn) return { ok: false };                                   // refused from every address
      if (turn.at - Date.now() > 4000) return { ok: false };             // not worth holding a look open for: the next look asks again
      if (turn.at > Date.now()) await new Promise((r) => setTimeout(r, turn.at - Date.now()));
      source = turn.way;
    }
    st.asked++;
    const began = Date.now();
    try {
      const res = await postFrom(source, url, body, timeoutMs);
      if (res.status === 429 && pacer) { st.failed++; pacer.rest(source, Date.now(), 10_000); tried.push(source); continue; }   // on at once from another address
      if (res.status === 429 || res.status >= 500) { st.failed++; if (pacer) pacer.rest(source, Date.now(), 2000); else hist.resting.set(url, Date.now() + (res.status === 429 ? 4000 : 2000)); return { ok: false }; }
      let j: { result?: unknown; error?: unknown } | null = null;
      try { j = JSON.parse(res.text); } catch { j = null; }
      if (!j || j.error) { st.failed++; return { ok: false }; }
      st.ms += Date.now() - began;
      if (j.result == null || (Array.isArray(j.result) && !j.result.length)) st.none++; else st.had++;
      return { ok: true, result: j.result as T };
    } catch { st.failed++; if (pacer) pacer.rest(source, Date.now(), 3000); else hist.resting.set(url, Date.now() + 3000); return { ok: false }; }
  }
};
/**
 * Ask our own node and nobody else: null when it has no answer or cannot be asked. For a first try that costs
 * nothing, where the caller has somewhere else to turn (`rpc` would go on to the other endpoints, unpaced).
 * `undefined` when no endpoint is ours.
 */
export async function rpcOwn<T = unknown>(method: string, params: unknown[] = [], timeoutMs = 4000): Promise<T | null | undefined> {
  const own = rpcUrls().filter(isOurs);
  if (!own.length) return undefined;
  for (const url of own) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: idc++, method, params }), cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) continue;
      const j = await res.json().catch(() => null);
      if (j && !j.error && j.result != null) return j.result as T;
    } catch { /* the next of ours, then the caller's other place */ }
  }
  return null;
}
/** A wallet's transactions, newest first, listed across the history lanes (listAcross). */
export function signaturesDeep(owner: string, limit: number, until: string | null) {
  startRpcProbe();
  return listAcross(lanesForHistory(), askHistory(10_000), owner, limit, until, usableLane);
}
/** One transaction from the history lanes (txAcross): null when the archive has none, throws when that is not known yet. */
export function txDeep<T = unknown>(sig: string, options: unknown, timeSec: number | null): Promise<T | null> {
  return txAcross<T>(lanesForHistory(), askHistory(6000), sig, options, timeSec, hist.horizons, Date.now, usableLane);
}
/** the history lanes can hold what `rpc` could not find */
export const historyApart = () => historyIsApart(setAside(), rpcUrls());
/** For the health report: what each history lane was asked and how it answered. No addresses. */
export function historyLaneStats() {
  return lanesForHistory().map((u, i) => { const st = laneStat(u), answered = st.had + st.none; return { i, archive: isArchive(u), setAside: setAside().includes(u), asked: st.asked, had: st.had, none: st.none, failed: st.failed, ms: answered ? Math.round(st.ms / answered) : null, resting: (hist.resting.get(u) || 0) > Date.now(), ...(isArchive(u) ? { addresses: archivePacer().size } : {}) }; });
}

/** Raw passthrough used by the /api/rpc proxy (body already validated). */
export async function rpcRaw(body: string): Promise<{ status: number; text: string }> {
  let method: string | undefined;
  try { const m = JSON.parse(body)?.method; if (typeof m === "string") method = m; } catch { /* batch or odd body: no per-method routing */ }
  const skip = new Set<string>();
  for (let hop = 0; hop < 4; hop++) {
    const { res, url } = await post(body, 15_000, method, skip);
    const text = await res.text();
    if (method && text.length < 2000 && text.includes('"error"')) {
      let err: { code?: number; message?: string } | null = null;
      try { err = JSON.parse(text)?.error; } catch { /* not json */ }
      if (isRefusal(err)) { refused.add(method + " " + url); skip.add(url); continue; }
    }
    return { status: res.status, text };
  }
  return { status: 502, text: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "no endpoint serves this query" } }) };
}

/** getMultipleAccounts in chunks of 100; returns the context slot and one Buffer (or null) per key. */
export async function getMultiple(keys: string[], commitment = "confirmed"): Promise<{ slot: number; data: (Buffer | null)[] }> {
  const out: (Buffer | null)[] = []; let slot = 0;
  const chunks: string[][] = []; for (let i = 0; i < keys.length; i += 100) chunks.push(keys.slice(i, i + 100));
  const res = await Promise.all(chunks.map((c) => rpc<any>("getMultipleAccounts", [c, { encoding: "base64", commitment }])));
  for (const r of res) {
    slot = Math.max(slot, r.context.slot);
    for (const v of r.value) out.push(v ? Buffer.from(v.data[0], "base64") : null);
  }
  return { slot, data: out };
}
export async function getProgramAccounts(program: string, filters: unknown[], dataSlice?: { offset: number; length: number }) {
  const r = await rpc<any[]>("getProgramAccounts", [program, { encoding: "base64", commitment: "confirmed", filters, ...(dataSlice ? { dataSlice } : {}) }], 30_000);
  const out = new Array<{ pubkey: string; data: Buffer }>(r.length);
  for (let i = 0; i < r.length; i++) {
    if ((i & 2047) === 2047) await new Promise<void>((resolve) => setImmediate(resolve));
    const x = r[i];
    out[i] = { pubkey: x.pubkey as string, data: Buffer.from(x.account.data[0], "base64") };
  }
  return out;
}
