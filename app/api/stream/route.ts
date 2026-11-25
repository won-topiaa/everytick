import { subscriptionStream } from "@/lib/server/subscription-stream";
import { indexer } from "@/features/perps/server/indexer";
import { findMarket } from "@/features/perps/server/util";
export const dynamic = "force-dynamic";
/** SSE: market state, aggregated fast-path depth and new trades for one market, at most every 400 ms. */
export async function GET(req: Request) {
  const s = findMarket(new URL(req.url).searchParams.get("market"));
  if (!s) return new Response("unknown market", { status: 404 });
  const ix = indexer(); const enc = new TextEncoder();
  let timer: NodeJS.Timeout | undefined, ka: NodeJS.Timeout | undefined;
  const stream = subscriptionStream(req.signal, ctl => {
    let lastGen = -1, lastSig = "", closed = false;
    const push = (v: unknown) => { if (!closed) try { ctl.enqueue(enc.encode(`data: ${JSON.stringify(v)}\n\n`)); } catch { closed = true; } };
    const tick = () => {
      if (ix.gen === lastGen) return; lastGen = ix.gen;
      const b = ix.book(s.cfg.symbol);
      const newer: typeof s.trades = []; for (const t of s.trades) { if (t.sig === lastSig) break; newer.push(t); }
      if (s.trades[0]) lastSig = s.trades[0].sig;
      push({ t: Date.now(), slot: ix.slot, mkt: ix.mktView(s), bids: b.bids.slice(0, 30), asks: b.asks.slice(0, 30), trades: newer.slice(0, 100), ws: ix.wsUp });
    };
    tick(); timer = setInterval(tick, 400); ka = setInterval(() => { if (!closed) try { ctl.enqueue(enc.encode(": ka\n\n")); } catch { closed = true; } }, 15000);
    return () => { closed = true; clearInterval(timer); clearInterval(ka); };
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store, no-transform", connection: "keep-alive", "x-accel-buffering": "no" } });
}
