import { sseStream } from "@/lib/server/subscription-stream";
import { openTape, subscribeTape, validMint, tapeStatus, tapeLastPrice } from "@/features/spot/server/tokentape";
import { knownPools, tokenKnown } from "@/features/spot/server/tokens";
import { SPOTFEED_URL, localHolderSummary, spotfeedPrints, spotfeedToken } from "@/features/spot/server/spotfeed";

export const dynamic = "force-dynamic";

/**
 * Ultra-low-latency live ticks & real-time on-chain stats for any Solana mint.
 * Primary path: pipes straight from our Rust Yellowstone PROCESSED engine (`et-spotfeed :8925`),
 * bypassing Node.js Geyser overhead. Falls back seamlessly to `tokentape.ts` when `:8925` is unavailable.
 */
export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  const { mint } = await ctx.params;
  if (!validMint(mint)) return new Response("bad mint", { status: 400 });

  // Probe Rust et-spotfeed (:8925) SSE upstream first
  const upstreamCtrl = new AbortController();
  const onAbort = () => upstreamCtrl.abort();
  req.signal.addEventListener("abort", onAbort, { once: true });

  let rustBody: ReadableStream<Uint8Array> | null = null;
  try {
    const r = await fetch(`${SPOTFEED_URL}/v1/stream/${mint}`, {
      cache: "no-store",
      headers: { accept: "text/event-stream" },
      signal: AbortSignal.any([upstreamCtrl.signal, AbortSignal.timeout(350)]),
    });
    if (r.ok && r.body) rustBody = r.body;
  } catch {
    rustBody = null;
  }

  const initialRustPrints = rustBody ? await spotfeedPrints(mint, 60) : null;
  const tape = rustBody ? null : openTape(mint, knownPools(mint));

  const stream = sseStream(req.signal, (sender) => {
    sender.sendJson(
      {
        type: "hello",
        now: Date.now(),
        status: rustBody ? { connected: true, engine: "rust-spotfeed" } : tapeStatus(),
        prints: initialRustPrints ?? tape?.prints.slice(-60) ?? [],
      },
      { droppable: false },
    );

    const pushStats = async () => {
      if (sender.closed) return;
      const known = tokenKnown(mint);
      const [sf, hold] = await Promise.all([
        spotfeedToken(mint),
        localHolderSummary(mint, known?.dev),
      ]);
      if (sender.closed) return;
      const last = tape ? tapeLastPrice(mint) : null;
      const price = sf?.price ?? last?.price ?? known?.price ?? null;
      const supply = known && known.price && known.mcap ? known.mcap / known.price : null;
      const mcap = sf?.mcap ?? (price && supply ? price * supply : known?.mcap ?? null);
      if (price != null || hold || sf) {
        sender.sendJson(
          {
            type: "stats",
            now: Date.now(),
            stats: {
              price,
              mcap,
              liqUsd: sf?.liqUsd ?? known?.liquidity ?? null,
              curve: sf?.curve ?? known?.curve ?? null,
              vol5m: sf?.vol5m ?? known?.vol5m ?? null,
              holders: hold?.holders ?? known?.holders ?? null,
              devPct: hold?.devPct ?? known?.dev_pct ?? null,
              top10Pct: hold?.top10Pct ?? known?.top10_pct ?? null,
              slot: sf?.lastSlot ?? hold?.slot ?? last?.slot ?? 0,
            },
          },
          { droppable: true, conflateKey: "stats" },
        );
      }
    };
    void pushStats();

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
        }, 5);
      }
    };

    let offTape: (() => void) | null = null;
    if (rustBody) {
      const reader = rustBody.getReader();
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
        } catch {
          /* upstream closed or client disconnected */
        } finally {
          try { await reader.cancel(); } catch { /* ignore */ }
        }
      })();
    } else if (tape) {
      offTape = subscribeTape(tape, (prints) => enqueue(prints));
    }

    const statsTimer = setInterval(() => { void pushStats(); }, 2500);
    const ping = setInterval(() => sender.sendJson({ type: "ping", now: Date.now() }, { droppable: true, conflateKey: "ping" }), 10_000);
    return () => {
      req.signal.removeEventListener("abort", onAbort);
      upstreamCtrl.abort();
      clearInterval(ping);
      clearInterval(statsTimer);
      if (timer) clearTimeout(timer);
      offTape?.();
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
