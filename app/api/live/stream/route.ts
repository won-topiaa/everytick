import { subscriptionStream } from "@/lib/server/subscription-stream";
import { live, matchSymbol } from "@/features/perps/server/live";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const u = new URL(req.url);
  const hub = live();
  await hub.ensureStats().catch(() => undefined);
  const symbol = matchSymbol(u.searchParams.get("symbol") || "SOL");
  const interval = Number(u.searchParams.get("interval") || 60);
  const stream = subscriptionStream(req.signal, controller => {
    const enc = new TextEncoder();
    const send = (frame: Uint8Array) => { try { controller.enqueue(frame); } catch { /* closed */ } };
    send(enc.encode(`data: ${JSON.stringify(hub.snapshot(symbol, interval))}\n\n`));
    const off = hub.subscribe(symbol, interval, send);
    const heartbeat = enc.encode(": ping\n\n");
    const ping = setInterval(() => send(heartbeat), 15000);
    return () => { clearInterval(ping); off(); };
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
