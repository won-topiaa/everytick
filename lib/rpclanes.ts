/**
 * Which RPC endpoints are ours and which are a provider's.
 *
 * Our own node is fast and costs nothing per call, but keeps only the last few hours of transactions (measured on
 * 2026-11-13: about three). A provider's endpoint keeps the chain's whole history and is paid per call. What needs
 * history older than our node keeps asks the provider's lanes; everything else stays as it was.
 */
export const PUBLIC_RPC = "https://api.mainnet.solana.com";
/** Solana 1.0 (16 Nov 2026) renamed mainnet-beta to mainnet; both names reach the same public endpoint (same genesis) */
export const PUBLIC_RPCS = [PUBLIC_RPC, "https://api.mainnet-beta.solana.com"];

/** an endpoint on this machine or on our private network */
export function isOurs(url: string): boolean {
  let host = "";
  try { host = new URL(url).hostname.replace(/^\[|\]$/g, ""); } catch { return false; }
  if (host === "localhost" || host === "::1" || host.endsWith(".internal") || host.endsWith(".local")) return true;
  const p = host.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return p[0] === 127 || p[0] === 10 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31);
}

/**
 * The lanes asked for history, in order: those set aside for it (INTEL_RPC), the other endpoints that are not our
 * own node, and the public endpoint last.
 *
 * Measured on the live servers on 2026-11-13: our own node keeps about three hours of transactions and the two
 * other configured lanes about a day. Only the public endpoint (or an archive lane, when one is set) keeps the
 * whole chain, and the public one answers slowly and meters callers. So no single lane is "the history": each is
 * asked in turn for what the ones before it did not have, and the archive is the one whose "nothing" is final.
 */
export function historyLanes(setAside: readonly string[], urls: readonly string[]): string[] {
  const named = [...setAside, ...urls].map((u) => (u || "").trim());
  return [...new Set([...named, ...(named.some((u) => PUBLIC_RPCS.includes(u)) ? [] : [PUBLIC_RPC])].filter(Boolean))].filter((u) => !isOurs(u));
}

/** the lane whose "there is nothing" is final: it keeps the whole chain */
export const isArchive = (url: string) => PUBLIC_RPCS.includes(url);

/** true when the history lanes can hold what the ordinary call could not find */
export function historyIsApart(setAside: readonly string[], urls: readonly string[]): boolean {
  const lanes = historyLanes(setAside, urls), plain = [...new Set(urls)];
  return !(lanes.length === 1 && plain.length === 1 && lanes[0] === plain[0]);
}

/**
 * How far back each lane has shown it keeps. A lane that had nothing for a transaction of time T keeps nothing
 * older than T either (a node's ledger is one unbroken stretch up to now), so it is not asked for older ones.
 * Forgotten after ten minutes, so one odd answer does not shut a lane out. A miss on a transaction younger than
 * ten minutes says nothing (the lane may only be behind) and is not noted.
 */
export class Horizons {
  private at = new Map<string, { time: number; noted: number }>();
  miss(url: string, timeSec: number | null, nowMs: number) {
    if (timeSec == null || nowMs / 1000 - timeSec < 600) return;
    const h = this.at.get(url);
    if (!h || nowMs - h.noted > 600_000 || timeSec > h.time) this.at.set(url, { time: timeSec, noted: nowMs });
  }
  lacks(url: string, timeSec: number | null, nowMs: number): boolean {
    const h = this.at.get(url);
    return !!h && timeSec != null && nowMs - h.noted <= 600_000 && timeSec <= h.time;
  }
}

export type Asked<T> = { ok: true; result: T } | { ok: false };
export type Ask = <T>(url: string, method: string, params: unknown[]) => Promise<Asked<T>>;
export interface SigInfo { signature: string; blockTime: number | null; err: unknown }

/**
 * A wallet's transactions, newest first, listed across the lanes: each lane continues below the oldest one the
 * lanes before it listed (a lane that does not know that signature answers with nothing, and the next is asked).
 * `whole`: the list is the wallet's own — it reached `limit`, or the archive was asked and had no more. A list
 * that is not whole is what the short-memory lanes happened to keep; the caller must not take it for the past.
 */
export async function listAcross(lanes: readonly string[], ask: Ask, owner: string, limit: number, until: string | null, usable: (url: string) => boolean = () => true): Promise<{ sigs: SigInfo[]; whole: boolean }> {
  const sigs: SigInfo[] = [], seen = new Set<string>();
  for (const url of lanes) {
    if (!usable(url)) continue;
    const before = sigs.length ? sigs[sigs.length - 1].signature : null;
    const a = await ask<SigInfo[]>(url, "getSignaturesForAddress", [owner, { limit: limit - sigs.length, ...(before ? { before } : {}), ...(until ? { until } : {}) }]);
    if (!a.ok || !Array.isArray(a.result)) continue;
    for (const s of a.result) if (s && typeof s.signature === "string" && !seen.has(s.signature)) { seen.add(s.signature); sigs.push(s); }
    if (sigs.length >= limit || isArchive(url)) return { sigs: sigs.slice(0, limit), whole: true };
  }
  return { sigs, whole: false };
}

/**
 * One transaction from the history lanes. The transaction when a lane has it; null when the archive says there is
 * none; throws when it could not be found out (a lane failed and none had it), so the caller asks again later.
 */
export async function txAcross<T>(lanes: readonly string[], ask: Ask, sig: string, options: unknown, timeSec: number | null, horizons: Horizons, nowMs: () => number = Date.now, usable: (url: string) => boolean = () => true): Promise<T | null> {
  let unknown = false;
  for (const url of lanes) {
    if (!usable(url)) { unknown = true; continue; }
    if (!isArchive(url) && horizons.lacks(url, timeSec, nowMs())) continue;
    const a = await ask<T | null>(url, "getTransaction", [sig, options]);
    if (!a.ok) { unknown = true; continue; }
    if (a.result) return a.result;
    if (isArchive(url)) return null;
    horizons.miss(url, timeSec, nowMs());
  }
  // no archive among the lanes (it is always the last of historyLanes): nothing final was said
  if (unknown || !lanes.some(isArchive)) throw new Error("history lanes not answering");
  return null;
}

/**
 * Several ways to one metered endpoint, one per source address of this machine.
 *
 * The public endpoint meters each address that calls it (about 40 requests in 10 s, and it refuses bursts well
 * below that; measured in production, see the project note of 2026-11-12). A machine with several addresses has
 * that allowance once per address. `take` hands out the way that may be used soonest and says when; each way is
 * used no faster than `gapMs`; one that was refused rests, and the caller goes on at once with another.
 * With one address this is plain pacing.
 */
export class Pacer {
  private nextAt = new Map<string, number>();
  private ways: string[];
  private gapMs: number;
  constructor(ways: readonly string[], gapMs: number) { this.ways = ways.length ? [...new Set(ways)] : [""]; this.gapMs = gapMs; }
  get size() { return this.ways.length; }
  /** The way to use and the moment it may be used; null when every way is in `not` (already tried for this request). */
  take(nowMs: number, not: readonly string[] = []): { way: string; at: number } | null {
    let best: string | null = null, bestAt = Infinity;
    for (const w of this.ways) {
      if (not.includes(w)) continue;
      const at = Math.max(nowMs, this.nextAt.get(w) || 0);
      if (at < bestAt) { best = w; bestAt = at; }
    }
    if (best === null) return null;
    this.nextAt.set(best, bestAt + this.gapMs);
    return { way: best, at: bestAt };
  }
  /** this way was refused: it is not handed out again for `ms` */
  rest(way: string, nowMs: number, ms: number) { this.nextAt.set(way, Math.max(this.nextAt.get(way) || 0, nowMs + ms)); }
}

/**
 * Reclaim the primary (index 0, typically local ~1 ms Agave RPC) as soon as its health probe confirms `ok === true`,
 * while staying on a healthy fallback endpoint during unprobed boot blips or active primary outages.
 */
export function pickRpcPrimary(
  configured: readonly string[],
  preferred: number,
  isHealthy: (url: string) => boolean | null | undefined,
): number {
  if (configured.length > 0 && preferred > 0 && isHealthy(configured[0]) === true) return 0;
  return preferred;
}

/** The machine's own addresses to call from, as set in RPC_SOURCE_IPS: IPv4 addresses, each once; anything else is left out. */
export function sourceAddresses(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const part of (raw || "").split(",")) {
    const ip = part.trim(), n = ip.split(".").map(Number);
    if (n.length === 4 && n.every((x) => Number.isInteger(x) && x >= 0 && x <= 255) && /^[0-9.]+$/.test(ip) && !out.includes(ip)) out.push(ip);
  }
  return out;
}
