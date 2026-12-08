import { allow, clientIp } from "@/lib/server/ratelimit";
import { acquireSseSlot } from "@/lib/server/sse-guard";
import { sseStream } from "@/lib/server/subscription-stream";
import { follow, watchStatus } from "@/features/wallet/server/watch";
import { tapeStatus } from "@/features/spot/server/tokentape";
import { tokenLookup } from "@/features/spot/server/tokens";
export const dynamic = "force-dynamic";

const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export async function GET(req: Request) {
  const wallets = [...new Set((new URL(req.url).searchParams.get("w") || "").split(",").map((s) => s.trim()).filter((s) => ADDR.test(s)))].slice(0, 25);
  const ip = clientIp(req);
  if (!allow("wstream:" + ip, 1, 2, 8)) return new Response("rate limited", { status: 429 });
  if (!wallets.length) return new Response("no wallets", { status: 400 });
  const release = acquireSseSlot("wallets", ip, 4);
  if (!release) return new Response("too many streams", { status: 429 });
  tapeStatus();
  const stream = sseStream(req.signal, (sender) => {
    sender.sendJson({ type: "hello", now: Date.now(), wallets: wallets.length, status: watchStatus(), live: !!process.env.GEYSER_URL }, { droppable: false });
    const off = follow(wallets, (m) => {
      if (sender.closed) return;
      const mints = [m.mint, m.other?.mint].filter((x): x is string => !!x);
      void Promise.all(mints.map((x) => tokenLookup(x).catch(() => null))).then((toks) => {
        if (sender.closed) return;
        const meta: Record<string, { symbol: string; price: number | null }> = {};
        toks.forEach((r, i) => { const t = r?.token; if (t) meta[mints[i]] = { symbol: t.symbol, price: t.price ?? null }; });
        sender.sendJson({ type: "move", now: Date.now(), move: m, meta }, { droppable: true });
      });
    });
    const ping = setInterval(() => sender.sendJson({ type: "ping", now: Date.now() }, { droppable: true, conflateKey: "ping" }), 15_000);
    return () => { clearInterval(ping); off(); release(); };
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no", connection: "keep-alive" } });
}
