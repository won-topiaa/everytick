import { sseStream } from "@/lib/server/subscription-stream";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { acquireSseSlot } from "@/lib/server/sse-guard";
import { live, matchSymbol } from "@/features/perps/server/live";
export const dynamic = "force-dynamic";

const HEARTBEAT = new TextEncoder().encode(": ping\n\n");
const TOP_BOOK_LEVELS = 30;

export async function GET(req: Request) {
  const ip = clientIp(req);
  if (!allow("livestream:" + ip, 1, 2, 10)) return new Response("rate limited", { status: 429 });
  const release = acquireSseSlot("live", ip, 8);
  if (!release) return new Response("too many streams", { status: 429 });
  const u = new URL(req.url);
  const hub = live();
  await hub.ensureStats().catch(() => undefined);
  const symbol = matchSymbol(u.searchParams.get("symbol") || "SOL");
  const interval = Number(u.searchParams.get("interval") || 60);
  const bookMode = u.searchParams.get("book");
  const bookLevels = bookMode === "top" ? TOP_BOOK_LEVELS : undefined;
  const rawLastId = req.headers.get("last-event-id") || u.searchParams.get("lastEventId") || "";
  const sinceSeq = /^\d+$/.test(rawLastId.trim()) ? Number(rawLastId.trim()) : 0;

  const stream = sseStream(req.signal, (sender) => {
    const replay = sinceSeq > 0 ? hub.replaySince(symbol, interval, sinceSeq) : { ok: false as const };
    if (replay.ok) {
      for (const frame of replay.frames) {
        if (!sender.send(frame, { droppable: false })) break;
      }
      sender.sendJson(
        { type: "resumed", now: Date.now(), seq: replay.seq, bookSeq: replay.bookSeq, replayed: replay.frames.length },
        { id: replay.seq, droppable: false },
      );
    } else {
      const snap = hub.snapshot(symbol, interval, bookLevels ? { bookLevels } : undefined);
      sender.sendJson(snap, { id: snap.seq, droppable: false });
    }
    const off = hub.subscribe(symbol, interval, (frame, meta) => {
      sender.send(frame, meta);
    });
    const ping = setInterval(() => {
      sender.ping(HEARTBEAT);
    }, 15_000);
    return () => {
      clearInterval(ping);
      off();
      release();
    };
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
