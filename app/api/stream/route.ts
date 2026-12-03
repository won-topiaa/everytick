import { sseStream } from "@/lib/server/subscription-stream";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { acquireSseSlot } from "@/lib/server/sse-guard";
import { indexer } from "@/features/perps/server/indexer";
import { findMarket } from "@/features/perps/server/util";
export const dynamic = "force-dynamic";
const KA = new TextEncoder().encode(": ka\n\n");
/** SSE: market state, aggregated fast-path depth and new trades for one market, at most every 400 ms. */
export async function GET(req: Request) {
  const ip = clientIp(req);
  if (!allow("mstream:" + ip, 1, 2, 10)) return new Response("rate limited", { status: 429 });
  const s = findMarket(new URL(req.url).searchParams.get("market"));
  if (!s) return new Response("unknown market", { status: 404 });
  const release = acquireSseSlot("market", ip, 8);
  if (!release) return new Response("too many streams", { status: 429 });
  const ix = indexer();
  const stream = sseStream(req.signal, (sender) => {
    let lastGen = -1, lastSig = "";
    const tick = () => {
      if (sender.closed || ix.gen === lastGen) return;
      lastGen = ix.gen;
      const b = ix.book(s.cfg.symbol);
      const newer: typeof s.trades = [];
      for (const t of s.trades) { if (t.sig === lastSig) break; newer.push(t); }
      if (s.trades[0]) lastSig = s.trades[0].sig;
      sender.sendJson(
        { t: Date.now(), slot: ix.slot, mkt: ix.mktView(s), bids: b.bids.slice(0, 30), asks: b.asks.slice(0, 30), trades: newer.slice(0, 100), ws: ix.wsUp },
        { droppable: true, conflateKey: "snap" },
      );
    };
    tick();
    const timer = setInterval(tick, 400);
    const ka = setInterval(() => { sender.ping(KA); }, 15_000);
    return () => { clearInterval(timer); clearInterval(ka); release(); };
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store, no-transform", connection: "keep-alive", "x-accel-buffering": "no" } });
}
