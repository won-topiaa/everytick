import { sseStream } from "@/lib/server/subscription-stream";
import { openTape, subscribeTape, validMint, tapeStatus } from "@/features/spot/server/tokentape";
import { knownPools } from "@/features/spot/server/tokens";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { acquireSseSlot } from "@/lib/server/sse-guard";
export const dynamic = "force-dynamic";

/** The same pool-priced, outlier-guarded, scale-adjusted tape supplies history and live ticks. */
export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  const ip = clientIp(req);
  if (!allow("tstream:" + ip, 1, 4, 16)) return new Response("rate limited", { status: 429 });
  const { mint } = await ctx.params;
  if (!validMint(mint)) return new Response("bad mint", { status: 400 });
  const release = acquireSseSlot("token", ip, 10);
  if (!release) return new Response("too many streams", { status: 429 });
  const tape = openTape(mint, knownPools(mint));

  const stream = sseStream(req.signal, (sender) => {
    sender.sendJson(
      { type: "hello", now: Date.now(), status: tapeStatus(), prints: tape.prints.slice(-80) },
      { droppable: false },
    );
    let buf: unknown[] = [];
    let timer: NodeJS.Timeout | null = null;
    const off = subscribeTape(tape, (prints) => {
      if (sender.closed || !prints.length) return;
      buf.push(...prints);
      if (buf.length > 200) buf = buf.slice(-200);
      if (!timer) {
        timer = setTimeout(() => {
          timer = null;
          const out = buf;
          buf = [];
          sender.sendJson({ type: "trades", now: Date.now(), prints: out }, { droppable: true });
        }, 25);
      }
    });
    const ping = setInterval(() => sender.sendJson(
      { type: "ping", now: Date.now() }, { droppable: true, conflateKey: "ping" },
    ), 10_000);
    return () => {
      clearInterval(ping);
      if (timer) clearTimeout(timer);
      off();
      release();
    };
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no", connection: "keep-alive" } });
}
