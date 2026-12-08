/**
 * Pure multi-EIP egress lane scheduler and per-(host, ip) 429 cooldown tracker.
 *
 * Isolates live user trading traffic ("trade") onto the host's clean secondary Elastic IPs
 * (RPC_SOURCE_IPS), keeping background loops ("bg") strictly on the primary IP ("") so
 * background indexing can never exhaust or stall live trading rate-limit buckets.
 */

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export type EgressLane = "trade" | "bg";

export function parseEgressIps(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const part of String(raw || "").split(",")) {
    const ip = part.trim();
    if (IPV4.test(ip) && !out.includes(ip)) out.push(ip);
  }
  return out;
}

/**
 * Candidate source IPs for a request:
 * - "trade": secondary clean EIPs first (rotated by cursor), primary ("") last as fallback.
 * - "bg": primary ("") ONLY — never allowed to touch the dedicated trading EIPs.
 */
export function laneCandidates(lane: EgressLane, secondaryIps: readonly string[], cursor: number): string[] {
  if (lane === "bg" || secondaryIps.length === 0) return [""];
  const n = secondaryIps.length;
  const start = ((cursor % n) + n) % n;
  const ordered: string[] = [];
  for (let i = 0; i < n; i++) ordered.push(secondaryIps[(start + i) % n]);
  ordered.push("");
  return ordered;
}

export class EgressState {
  private rest = new Map<string, number>();
  private cursors = new Map<string, number>();
  private okCounts = new Map<string, number>();
  private limitCounts = new Map<string, number>();

  private key(host: string, ip: string): string {
    return host + "|" + (ip || "primary");
  }

  isResting(host: string, ip: string, now: number): boolean {
    return (this.rest.get(this.key(host, ip)) || 0) > now;
  }

  mark429(host: string, ip: string, now: number, retryAfterSec = 0, minMs = 2500, maxMs = 15_000): number {
    const waitMs = Math.max(minMs, Math.min(maxMs, (retryAfterSec > 0 ? retryAfterSec * 1000 : minMs)));
    const k = this.key(host, ip);
    this.rest.set(k, now + waitMs);
    this.limitCounts.set(k, (this.limitCounts.get(k) || 0) + 1);
    return waitMs;
  }

  markOk(host: string, ip: string): void {
    const k = this.key(host, ip);
    this.okCounts.set(k, (this.okCounts.get(k) || 0) + 1);
  }

  nextCursor(host: string): number {
    const cur = this.cursors.get(host) || 0;
    this.cursors.set(host, cur + 1);
    return cur;
  }

  pickOrder(host: string, lane: EgressLane, secondaryIps: readonly string[], now: number): string[] {
    const all = laneCandidates(lane, secondaryIps, this.nextCursor(host));
    const ready = all.filter((ip) => !this.isResting(host, ip, now));
    return ready.length ? ready : all;
  }

  earliestReadyIn(host: string, ips: readonly string[], now: number): number {
    let minWait = Infinity;
    for (const ip of ips) {
      const until = this.rest.get(this.key(host, ip)) || 0;
      const w = Math.max(0, until - now);
      if (w < minWait) minWait = w;
    }
    return Number.isFinite(minWait) ? minWait : 0;
  }

  snapshot(secondaryIps: readonly string[], now = Date.now()) {
    const resting: Record<string, number> = {};
    for (const [k, until] of this.rest) {
      if (until > now) resting[k] = until - now;
    }
    return {
      cleanIps: secondaryIps.length,
      resting,
      ok: Object.fromEntries(this.okCounts),
      limited: Object.fromEntries(this.limitCounts),
    };
  }
}

/** Keeps only configured source IPv4 addresses that are currently bound on a local interface. */
export function filterBoundIps(configured: readonly string[], boundLocalIps: ReadonlySet<string>): string[] {
  if (!configured.length || !boundLocalIps.size) return [];
  return configured.filter((ip) => boundLocalIps.has(ip));
}
