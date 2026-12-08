import { live } from "@/features/perps/server/live";
import { rpc, rpcHealth } from "@/lib/server/rpc";
import { geyserStatus } from "@/features/spot/server/geyser";
import { tapeStatus } from "@/features/spot/server/tokentape";
import { jupStats } from "@/features/spot/server/jupbudget";
import { routeStats } from "@/features/perps/server/sender";
import { ROLE, WORKER_URL } from "@/lib/server/role";
import { loopLag } from "@/lib/server/looplag";
import { sseMetrics } from "@/lib/server/subscription-stream";
import { egressFetch, egressStats } from "@/lib/server/egress";
import { internalRequest } from "@/lib/server/internal";
export const dynamic = "force-dynamic";

let phoenixProbeCache: { at: number; ok: boolean; ms: number; note?: string } | null = null;

/**
 * Everything an order needs: market data, the order service (relay), the Solana RPC and Phoenix's API.
 * The public answer is only ok + 200/503; the details are for the loopback and operators (lib/server/internal.ts).
 */
export async function GET(req: Request) {
  const checks: Record<string, { ok: boolean; ms?: number; note?: string }> = {};
  const time = async (name: string, fn: () => Promise<unknown>) => {
    const t = Date.now();
    try { await fn(); checks[name] = { ok: true, ms: Date.now() - t }; }
    catch (e) { checks[name] = { ok: false, ms: Date.now() - t, note: String((e as Error)?.message || e).slice(0, 120) }; }
  };
  let markets = 0;
  await time("markets", async () => { const hub = live(); markets = hub.list().length; if (!hub.ready || !markets) throw new Error("hub not ready"); });
  await Promise.all([
    time("relay", async () => {
      const r = await fetch("http://127.0.0.1:" + (process.env.RELAY_PORT || 8791) + "/ready", { cache:"no-store", signal: AbortSignal.timeout(3000) });
      if (!r.ok || (await r.json()).ready!==true) throw new Error("relay metadata readiness " + r.status);
    }),
    time("rpc", async () => { const slot = await rpc<number>("getSlot", [], 4000); if (!(slot > 0)) throw new Error("no slot"); }),
    (async () => {
      const now = Date.now();
      const ttl = phoenixProbeCache?.note?.includes("429") ? 60_000 : 30_000;
      if (phoenixProbeCache && now - phoenixProbeCache.at < ttl) {
        checks.phoenix = { ok: phoenixProbeCache.ok, ms: phoenixProbeCache.ms, ...(phoenixProbeCache.note ? { note: phoenixProbeCache.note } : {}) };
        return;
      }
      await time("phoenix", async () => {
        const r = await egressFetch((process.env.DATA_API_URL || "https://perp-api.phoenix.trade").replace(/\/$/, "") + "/v1/markets/stats/latest", { lane: "trade", timeoutMs: 4000 });
        if (!r.ok) throw new Error("api " + r.status);
      });
      phoenixProbeCache = { at: Date.now(), ok: !!checks.phoenix?.ok, ms: checks.phoenix?.ms ?? 0, note: checks.phoenix?.note };
    })(),
  ]);
  // phoenix's public stats API rate-limits now and then: reported, not fatal (trading goes on chain)
  const ok = ["markets", "relay", "rpc"].every((k) => checks[k]?.ok);
  if (!internalRequest(req)) return Response.json({ ok }, { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } });
  const node = rpcHealth();
  // token side: in production it lives in the worker process
  let worker: unknown = null;
  if (ROLE === "web") worker = await fetch(WORKER_URL + "/api/worker/health", { signal: AbortSignal.timeout(800) }).then((r) => r.json()).catch(() => ({ ok: false }));
  return Response.json({
    ok, markets, checks, time: Date.now(),
    node: { rpc: node, local: node.find((n) => n.local) || null, geyser: geyserStatus(), tape: tapeStatus() },
    send: routeStats, jupiter: jupStats(), sse: sseMetrics(), egress: egressStats(), role: ROLE, lag: loopLag(), worker,
  }, { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } });
}
