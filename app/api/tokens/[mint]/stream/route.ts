import { sseStream } from "@/lib/server/subscription-stream";
import { openTape, subscribeTape, validMint, tapeStatus, type TapePrint } from "@/features/spot/server/tokentape";
import { knownPools } from "@/features/spot/server/tokens";
import { SPOTFEED_URL, spotfeedPrints } from "@/features/spot/server/spotfeed";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { acquireSseSlot } from "@/lib/server/sse-guard";
export const dynamic = "force-dynamic";

function mergePrints(a: TapePrint[], b: TapePrint[] | null): TapePrint[] {
  if (!b?.length) return a.slice(-80);
  if (!a.length) return b.slice(-80);
  const seen = new Set<string>();
  const out: TapePrint[] = [];
  for (const p of [...b, ...a]) {
    if (!p?.id || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  out.sort((x, y) => x.time - y.time);
  return out.slice(-80);
}

/**
 * Live ticks for one mint. Pipes straight from Rust `et-spotfeed :8925` when available (5ms coalesce,
 * <2ms initial print history in RAM), with seamless fallback to Node `tokentape.ts`.
 */
export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  const ip = clientIp(req);
  if (!allow("tstream:" + ip, 1, 4, 16)) return new Response("rate limited", { status: 429 });
  const { mint } = await ctx.params;
  if (!validMint(mint)) return new Response("bad mint", { status: 400 });
  const release = acquireSseSlot("token", ip, 10);
  if (!release) return new Response("too many streams", { status: 429 });

  const upstreamCtrl = new AbortController();
  const onAbort = () => upstreamCtrl.abort();
  req.signal.addEventListener("abort", onAbort, { once: true });

  const [rustRes, initialSf] = await Promise.all([
    fetch(`${SPOTFEED_URL}/v1/stream/${mint}`, {
      cache: "no-store",
      headers: { accept: "text/event-stream" },
      signal: AbortSignal.any([upstreamCtrl.signal, AbortSignal.timeout(250)]),
    }).then((r) => (r.ok && r.body ? r.body : null)).catch(() => null),
    spotfeedPrints(mint, 80),
  ]);

  const tape = rustRes ? null : openTape(mint, knownPools(mint));
  const initialPrints = mergePrints(tape?.prints ?? [], initialSf);

  const stream = sseStream(req.signal, (sender) => {
    sender.sendJson(
      {
        type: "hello",
        now: Date.now(),
        status: rustRes ? { connected: true, engine: "rust-spotfeed" } : tapeStatus(),
        prints: initialPrints,
      },
      { droppable: false },
    );
    let buf: unknown[] = [];
    let timer: NodeJS.Timeout | null = null;
    const enqueue = (prints: unknown[]) => {
      if (sender.closed || !prints.length) return;
      buf.push(...prints);
      if (buf.length > 200) buf = buf.slice(-200);
      if (!timer) {
        timer = setTimeout(() => {
          timer = null;
          const out = buf;
          buf = [];
          sender.sendJson({ type: "trades", now: Date.now(), prints: out }, { droppable: true });
        }, rustRes ? 8 : 25);
      }
    };

    let off: (() => void) | null = null;
    if (rustRes) {
      const reader = rustRes.getReader();
      const decoder = new TextDecoder();
      let rem = "";
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done || sender.closed) break;
            rem += decoder.decode(value, { stream: true });
            const lines = rem.split("\n");
            rem = lines.pop() || "";
            const batch: unknown[] = [];
            for (const line of lines) {
              if (!line.startsWith("data:")) continue;
              const raw = line.slice(5).trim();
              if (!raw) continue;
              try { batch.push(JSON.parse(raw)); } catch { /* ignore malformed frame */ }
            }
            if (batch.length) enqueue(batch);
          }
        } catch { /* closed */ } finally {
          try { reader.releaseLock(); } catch { /* ignore */ }
          // Seamless auto-fallback to Node Yellowstone tape if et-spotfeed restarts mid-stream
          if (!sender.closed && !req.signal.aborted) {
            const fallbackTape = openTape(mint, knownPools(mint));
            off = subscribeTape(fallbackTape, (prints) => enqueue(prints));
          }
        }
      })();
    } else if (tape) {
      off = subscribeTape(tape, (prints) => enqueue(prints));
    }

    const ping = setInterval(() => sender.sendJson({ type: "ping", now: Date.now() }, { droppable: true, conflateKey: "ping" }), 10_000);
    return () => {
      req.signal.removeEventListener("abort", onAbort);
      upstreamCtrl.abort();
      clearInterval(ping);
      if (timer) clearTimeout(timer);
      if (off) off();
      release();
    };
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no", connection: "keep-alive" } });
}
