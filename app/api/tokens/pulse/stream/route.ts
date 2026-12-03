import { sseStream } from "@/lib/server/subscription-stream";
import { pulse } from "@/features/spot/server/tokens";
import { liquidity } from "@/features/spot/server/liquidity";
import { riskPass } from "@/features/workspace/tokencols";

export const dynamic = "force-dynamic";

/**
 * Sub-second live Trenches SSE stream: pushes fresh / stretch / migrated launches (up to 100 per stage)
 * plus live Yellowstone Geyser DEX liquidity events every 800ms whenever the snapshot advances.
 * Zero nginx buffering (x-accel-buffering: no), zero HTTP poll handshake overhead.
 */
export async function GET(req: Request) {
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
        const p = pulse(pad, risk, limit);
        const liq = await liquidity().catch(() => ({ events: [] as unknown[] }));
        const evs = Array.isArray(liq?.events) ? liq.events.slice(0, 30) : [];
        const topF = p.fresh[0]?.mint || "";
        const topS = p.stretch[0]?.mint || "";
        const topM = p.migrated[0]?.mint || "";
        const topL = (evs[0] as { seq?: number } | undefined)?.seq || 0;
        const sig = `${p.counts?.tracked || 0}:${p.counts?.launched1h || 0}:${topF}:${topS}:${topM}:${topL}:${p.fresh.length}:${p.stretch.length}:${p.migrated.length}`;
        if (!force && sig === lastSig) return;
        lastSig = sig;
        sender.sendJson(
          {
            type: "pulse",
            now: Date.now(),
            counts: p.counts,
            fresh: p.fresh,
            stretch: p.stretch,
            migrated: p.migrated,
            liquidity: evs,
          },
          { droppable: !force, conflateKey: "pulse" },
        );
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
