import "server-only";
import https from "node:https";
import os from "node:os";
import { EgressState, filterBoundIps, laneCandidates, parseEgressIps, type EgressLane } from "../egress";
import { shared } from "./shared";

export type { EgressLane };

interface EgressRuntime {
  state: EgressState;
  agents: Map<string, https.Agent>;
}

const rt = shared<EgressRuntime>("egressPool", () => ({
  state: new EgressState(),
  agents: new Map(),
}));

let localIpCache: { at: number; ips: Set<string> } | null = null;
export function boundLocalIpv4Set(): Set<string> {
  const now = Date.now();
  if (localIpCache && now - localIpCache.at < 30_000) return localIpCache.ips;
  const ips = new Set<string>();
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const addr of list || []) {
      if (addr && (addr.family === "IPv4" || String(addr.family) === "4") && !addr.internal && addr.address) {
        ips.add(addr.address);
      }
    }
  }
  localIpCache = { at: now, ips };
  return ips;
}

export function cleanEgressIps(): string[] {
  return filterBoundIps(parseEgressIps(process.env.RPC_SOURCE_IPS), boundLocalIpv4Set());
}

function agentFor(source: string): https.Agent {
  let agent = rt.agents.get(source);
  if (!agent) {
    agent = new https.Agent({ keepAlive: true, maxSockets: 8, localAddress: source });
    rt.agents.set(source, agent);
  }
  return agent;
}

export interface EgressRawResponse {
  ok: boolean;
  status: number;
  retryAfter: number;
  headers: Record<string, string>;
  text: string;
}

/** Single HTTP/HTTPS request bound to a specific local IPv4 address ("" = host primary IP). */
export function boundRequest(
  source: string,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  timeoutMs = 10_000,
): Promise<EgressRawResponse> {
  const u = new URL(url);
  if (!source || u.protocol !== "https:") {
    return fetch(url, {
      method: init.method || "GET",
      headers: init.headers,
      body: init.body,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    }).then(async (r) => {
      const headers: Record<string, string> = {};
      r.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
      return {
        ok: r.ok,
        status: r.status,
        retryAfter: Number(headers["retry-after"]) || 0,
        headers,
        text: await r.text(),
      };
    });
  }
  const method = (init.method || "GET").toUpperCase();
  const body = init.body;
  const headers: Record<string, string> = { ...(init.headers || {}) };
  if (body !== undefined && !("content-length" in headers) && !("Content-Length" in headers)) {
    headers["content-length"] = String(Buffer.byteLength(body));
  }
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        method,
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        agent: agentFor(source),
        localAddress: source,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const parts: Buffer[] = [];
        res.on("data", (c: Buffer) => parts.push(c));
        res.on("end", () => {
          const status = res.statusCode || 0;
          const outHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === "string") outHeaders[k.toLowerCase()] = v;
            else if (Array.isArray(v)) outHeaders[k.toLowerCase()] = v.join(", ");
          }
          resolve({
            ok: status >= 200 && status < 300,
            status,
            retryAfter: Number(outHeaders["retry-after"]) || 0,
            headers: outHeaders,
            text: Buffer.concat(parts).toString("utf8"),
          });
        });
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (body !== undefined) req.end(body);
    else req.end();
  });
}

function toResponse(raw: EgressRawResponse): Response {
  const headers = new Headers();
  if (raw.headers["content-type"]) headers.set("content-type", raw.headers["content-type"]);
  if (raw.headers["retry-after"]) headers.set("retry-after", raw.headers["retry-after"]);
  return new Response(raw.text, { status: raw.status || 503, headers });
}

/**
 * Multi-EIP fetch with strict trade/bg lane isolation and instant 429 failover across clean IPs.
 * Only retries on HTTP 429 or transient transport errors (never retries non-idempotent 5xx unless caller opts in).
 */
export async function egressFetch(
  url: string,
  opts: {
    lane?: EgressLane;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    maxWaitOn429Ms?: number;
  } = {},
): Promise<Response> {
  const lane = opts.lane || "trade";
  const timeoutMs = opts.timeoutMs || 10_000;
  const maxWait = opts.maxWaitOn429Ms ?? (lane === "trade" ? 1500 : 0);
  const host = new URL(url).hostname;
  const ips = cleanEgressIps();
  const init = { method: opts.method, headers: opts.headers, body: opts.body };

  let lastRaw: EgressRawResponse | null = null;
  let lastErr: unknown = null;

  for (let round = 0; round < (lane === "trade" ? 2 : 1); round++) {
    const now = Date.now();
    const order = rt.state.pickOrder(host, lane, ips, now);
    for (const src of order) {
      if (round === 0 && rt.state.isResting(host, src, Date.now()) && order.some((x) => !rt.state.isResting(host, x, Date.now()))) {
        continue;
      }
      try {
        const raw = await boundRequest(src, url, init, timeoutMs);
        if (raw.status === 429) {
          rt.state.mark429(host, src, Date.now(), raw.retryAfter);
          lastRaw = raw;
          continue;
        }
        rt.state.markOk(host, src);
        return toResponse(raw);
      } catch (e) {
        rt.state.mark429(host, src, Date.now(), 2, 1500, 3000);
        lastErr = e;
      }
    }
    if (round === 0 && lane === "trade" && maxWait > 0 && lastRaw?.status === 429) {
      const wait = Math.min(maxWait, rt.state.earliestReadyIn(host, laneCandidates("trade", ips, 0), Date.now()) || 600);
      if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
    } else {
      break;
    }
  }
  if (lastRaw) return toResponse(lastRaw);
  throw lastErr instanceof Error ? lastErr : new Error("upstream unavailable");
}

export function egressStats() {
  return rt.state.snapshot(cleanEgressIps());
}
