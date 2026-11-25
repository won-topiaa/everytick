import { subscriptionStream } from "@/lib/server/subscription-stream";
import { findMarket, tickingEnabled } from "@/features/perps/server/util";
import { displayTrades, meta } from "@/features/perps/server/display";
import { marketFrom } from "@/features/perps/server/display";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  if (!tickingEnabled()) return new Response("disabled", { status: 404 });
  const s = findMarket(marketFrom(req)); if (!s) return new Response("unknown market", { status: 404 });
  const enc = new TextEncoder(); let timer: NodeJS.Timeout | undefined;
  const stream = subscriptionStream(req.signal, ctl => {
    let seq = 1, prev = displayTrades(s.cfg, s.trades);
    const send = (v: unknown) => { try { ctl.enqueue(enc.encode(`data: ${JSON.stringify(v)}\n\n`)); } catch { clearInterval(timer); } };
    send({ type: "snapshot", seq, cursor: `${s.cfg.symbol}:${seq}`, publishedAt: Date.now(), data: { ...meta(s.cfg), trades: prev } });
    timer = setInterval(() => {
      const cur = displayTrades(s.cfg, s.trades); const ids = cur.map((x) => x.identity);
      if (ids.length === prev.length && ids.every((x, i) => x === prev[i].identity)) { try { ctl.enqueue(enc.encode(": keepalive\n\n")); } catch {} return; }
      const old = new Set(prev.map((x) => x.identity)); seq++;
      send({ type: "trade_delta", base: seq - 1, seq, cursor: `${s.cfg.symbol}:${seq}`, publishedAt: Date.now(), ids, trades: cur.filter((x) => !old.has(x.identity)), meta: meta(s.cfg) });
      prev = cur;
    }, 2000);
    return () => { clearInterval(timer); };
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "access-control-allow-origin": "*", "access-control-allow-headers": "Authorization" } });
}
