import { sseStream } from "@/lib/server/subscription-stream";
import { openTape, subscribeTape, validMint, tapeStatus } from "@/features/spot/server/tokentape";
import { knownPools } from "@/features/spot/server/tokens";
export const dynamic = "force-dynamic";
/**
 * Live ticks for one mint. Prints are coalesced for 25 ms so a burst of swaps in one slot is one frame,
 * and each frame carries the server clock so the client can show how far behind the chain it is.
 */
export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  const { mint } = await ctx.params;
  if (!validMint(mint)) return new Response("bad mint", { status: 400 });
  const tape = openTape(mint, knownPools(mint));
  const stream = sseStream(req.signal, (sender) => {
    sender.sendJson({ type: "hello", now: Date.now(), status: tapeStatus(), prints: tape.prints.slice(-60) }, { droppable: false });
    let buf: unknown[] = [];
    let timer: NodeJS.Timeout | null = null;
    const off = subscribeTape(tape, (prints) => {
      if (sender.closed) return;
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
    const ping = setInterval(() => sender.sendJson({ type: "ping", now: Date.now() }, { droppable: true, conflateKey: "ping" }), 10_000);
    return () => { clearInterval(ping); if (timer) clearTimeout(timer); off(); };
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no", connection: "keep-alive" } });
}
