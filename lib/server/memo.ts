/**
 * Hot GET routes answer from a serialized body that is rebuilt at most every `ttlMs`. A thousand viewers
 * polling the market list cost one JSON.stringify per window instead of a thousand, and callers that arrive
 * while a rebuild is running share it.
 */
type Entry = { at: number; body: string | Uint8Array<ArrayBuffer>; status: number; pending: Promise<void> | null };
const encoder = new TextEncoder();
const g = globalThis as unknown as { __etMemo?: Map<string, Entry> };
const store = (g.__etMemo ??= new Map<string, Entry>());

export async function cachedJson(key: string, ttlMs: number, build: () => unknown | Promise<unknown>, headers: Record<string, string> = { "cache-control": "no-store" }, status = 200): Promise<Response> {
  let e = store.get(key);
  const now = Date.now();
  if (!e || now - e.at > ttlMs) {
    if (!e) {
      if (store.size >= 2000) for (const [k, v] of store) if (!v.pending && now - v.at > 60_000) store.delete(k);
      e = { at: 0, body: "", status, pending: null };
      store.set(key, e);
    }
    const entry = e;
    if (!entry.pending) {
      entry.pending = Promise.resolve().then(async () => {
        try {
          const text = JSON.stringify(await build());
          // Large candle and market snapshots have identical UTF-8 bytes for everyone within this window.
          entry.body = text && text.length >= 4096 ? encoder.encode(text) : text;
          entry.status = status;
          entry.at = Date.now();
        }
        finally { entry.pending = null; }
      });
    }
    // First build must be awaited; afterwards a slightly old body is better than a queue — but only slightly.
    // A key nobody asked for in a while (a chart timeframe last opened two hours ago) held a body that old, and
    // the first viewer back got it: candles that stopped two hours ago. Past a few windows the caller waits.
    const tooOld = now - entry.at > Math.min(30_000, Math.max(1_000, ttlMs * 10));
    if (!entry.body || tooOld) await entry.pending; else void entry.pending.catch(() => undefined);
  }
  return new Response(e.body, { status: e.status, headers: { "content-type": "application/json", ...headers } });
}
