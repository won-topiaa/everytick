import { sseStream } from "@/lib/server/subscription-stream";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { acquireSseSlot } from "@/lib/server/sse-guard";
import { findMarket, tickingEnabled } from "@/features/perps/server/util";
import { displayTrades, meta, marketFrom } from "@/features/perps/server/display";
export const dynamic = "force-dynamic";
const KA = new TextEncoder().encode(": keepalive\n\n");
export async function GET(req: Request) {
  if (!tickingEnabled()) return new Response("disabled", { status: 404 });
  const ip = clientIp(req);
  if (!allow("dstream:" + ip, 1, 2, 10)) return new Response("rate limited", { status: 429 });
  const s = findMarket(marketFrom(req));
  if (!s) return new Response("unknown market", { status: 404 });
  const release = acquireSseSlot("display", ip, 8);
  if (!release) return new Response("too many streams", { status: 429 });
  const stream = sseStream(req.signal, (sender) => {
    let seq = 1, prev = displayTrades(s.cfg, s.trades);
    sender.sendJson({ type: "snapshot", seq, cursor: `${s.cfg.symbol}:${seq}`, publishedAt: Date.now(), data: { ...meta(s.cfg), trades: prev } }, { id: seq, droppable: false });
    const timer = setInterval(() => {
      if (sender.closed) return;
      const cur = displayTrades(s.cfg, s.trades);
      const ids = cur.map((x) => x.identity);
      if (ids.length === prev.length && ids.every((x, i) => x === prev[i].identity)) {
        sender.ping(KA);
        return;
      }
      const old = new Set(prev.map((x) => x.identity));
      seq++;
      sender.sendJson(
        { type: "trade_delta", base: seq - 1, seq, cursor: `${s.cfg.symbol}:${seq}`, publishedAt: Date.now(), ids, trades: cur.filter((x) => !old.has(x.identity)), meta: meta(s.cfg) },
        { id: seq, droppable: true },
      );
      prev = cur;
    }, 2000);
    return () => { clearInterval(timer); release(); };
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "access-control-allow-origin": "*", "access-control-allow-headers": "Authorization" } });
}
