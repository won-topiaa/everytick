import { subscriptionStream } from "@/lib/server/subscription-stream";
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
  const stream = subscriptionStream(req.signal, controller => {
    const enc = new TextEncoder();
    const send = (obj: unknown) => { try { controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`)); } catch { /* closed */ } };
    send({ type: "hello", now: Date.now(), status: tapeStatus(), prints: tape.prints.slice(-60) });
    let buf: unknown[] = [];
    let timer: NodeJS.Timeout | null = null;
    const off = subscribeTape(tape, (prints) => {
      buf.push(...prints);
      if (!timer) timer = setTimeout(() => { timer = null; const out = buf; buf = []; send({ type: "trades", now: Date.now(), prints: out }); }, 25);
    });
    const ping = setInterval(() => send({ type: "ping", now: Date.now() }), 10_000);
    return () => { clearInterval(ping); if (timer) clearTimeout(timer); off(); };
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no", connection: "keep-alive" } });
}
