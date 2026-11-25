import { subscriptionStream } from "@/lib/server/subscription-stream";
import { follow, watchStatus } from "@/features/wallet/server/watch";
import { tapeStatus } from "@/features/spot/server/tokentape";
import { tokenLookup } from "@/features/spot/server/tokens";
export const dynamic = "force-dynamic";

/**
 * Followed wallets, live: ?w=<address>,<address>… (at most 25). Every transaction of one of them arrives as a move
 * (bought, sold, swapped, received, sent) with the token's symbol and, where it is known, its price, the moment the
 * node sees it. (Under /api/tokens/ because that is where the CDN already streams without caching: the static
 * segment `wallets` is matched before a token's [mint].)
 */
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export async function GET(req: Request) {
  const wallets = [...new Set((new URL(req.url).searchParams.get("w") || "").split(",").map((s) => s.trim()).filter((s) => ADDR.test(s)))].slice(0, 25);
  if (!wallets.length) return new Response("no wallets", { status: 400 });
  tapeStatus();
  const stream = subscriptionStream(req.signal, controller => {
    const enc = new TextEncoder();
    const send = (obj: unknown) => { try { controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`)); } catch { /* closed */ } };
    send({ type: "hello", now: Date.now(), wallets: wallets.length, status: watchStatus(), live: !!process.env.GEYSER_URL });
    const off = follow(wallets, (m) => {
      const mints = [m.mint, m.other?.mint].filter((x): x is string => !!x);
      void Promise.all(mints.map((x) => tokenLookup(x).catch(() => null))).then((toks) => {
        const meta: Record<string, { symbol: string; price: number | null }> = {};
        toks.forEach((r, i) => { const t = r?.token; if (t) meta[mints[i]] = { symbol: t.symbol, price: t.price ?? null }; });
        send({ type: "move", now: Date.now(), move: m, meta });
      });
    });
    const ping = setInterval(() => send({ type: "ping", now: Date.now() }), 15_000);
    return () => { clearInterval(ping); off(); };
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no", connection: "keep-alive" } });
}
