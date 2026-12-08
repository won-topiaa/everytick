import { sseStream } from "@/lib/server/subscription-stream";
import { pulse } from "@/features/spot/server/tokens";
import { liquidity } from "@/features/spot/server/liquidity";
import { riskPass } from "@/features/workspace/tokencols";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { acquireSseSlot } from "@/lib/server/sse-guard";
import { shared } from "@/lib/server/shared";

export const dynamic = "force-dynamic";

interface CoalescedPulse {
  at: number;
  sig: string;
  payload: Record<string, unknown>;
}
const snapCache = shared("pulseSseSnapCache", () => new Map<string, CoalescedPulse>());

/** Coalesce pulse + liquidity reads across all concurrent SSE clients within a 450ms window. */
async function readPulseSnapshot(pad: string | null, risk: ReturnType<typeof riskPass>, limit: number): Promise<CoalescedPulse> {
  const key = `${pad || ""}:${String(risk)}:${limit}`;
  const now = Date.now();
  const hit = snapCache.get(key);
  if (hit && now - hit.at < 450) return hit;

  const p = pulse(pad, risk, limit);
  const liq = await liquidity().catch(() => ({ events: [] as unknown[] }));
  const evs = Array.isArray(liq?.events) ? liq.events.slice(0, 30) : [];
  const topF = p.fresh[0]?.mint || "";
  const topS = p.stretch[0]?.mint || "";
  const topM = p.migrated[0]?.mint || "";
  const topL = (evs[0] as { seq?: number } | undefined)?.seq || 0;
  const sig = `${p.counts?.tracked || 0}:${p.counts?.launched1h || 0}:${topF}:${topS}:${topM}:${topL}:${p.fresh.length}:${p.stretch.length}:${p.migrated.length}`;
  const snap: CoalescedPulse = {
    at: now,
    sig,
    payload: {
      type: "pulse",
      now,
      counts: p.counts,
      fresh: p.fresh,
      stretch: p.stretch,
      migrated: p.migrated,
      liquidity: evs,
    },
  };
  if (snapCache.size > 32) snapCache.clear();
  snapCache.set(key, snap);
  return snap;
}

/**
 * Sub-second live Trenches SSE stream with per-IP rate/concurrency guards and 450ms shared snapshot coalescing.
 */
export async function GET(req: Request) {
  const ip = clientIp(req);
  if (!allow("tpulsestream:" + ip, 1, 2, 8)) return Response.json({ error: "rate limited" }, { status: 429 });
  const release = acquireSseSlot("pulse", ip, 8);
  if (!release) return Response.json({ error: "too many streams" }, { status: 429 });

  const sp = new URL(req.url).searchParams;
  const pad = sp.get("pad");
  const risk = riskPass(sp.get("risk"));
  const rawLim = Number(sp.get("limit") || 100);
  const limit = Number.isFinite(rawLim) ? Math.max(20, Math.min(120, Math.round(rawLim))) : 100;

  const stream = sseStream(req.signal, (sender) => {
    let lastSig = "";

    const push = async (force: boolean) => {
      if (sender.closed) return;
      try {
        const snap = await readPulseSnapshot(pad, risk, limit);
        if (!force && snap.sig === lastSig) return;
        lastSig = snap.sig;
        sender.sendJson(snap.payload, { droppable: !force, conflateKey: "pulse" });
      } catch {
        // transient worker warmup; retry next tick
      }
    };

    void push(true);
    const tick = setInterval(() => void push(false), 800);
    const ping = setInterval(() => {
      if (!sender.closed) sender.sendJson({ type: "ping", now: Date.now() }, { droppable: true, conflateKey: "ping" });
    }, 10_000);

    return () => {
      clearInterval(tick);
      clearInterval(ping);
      release();
    };
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
      connection: "keep-alive",
    },
  });
}
