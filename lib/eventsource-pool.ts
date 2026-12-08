/**
 * Shared client-side EventSource multiplexer and CEX hot-path state helpers.
 *
 * - `acquireEventSource(url)`: Reference-counted SSE connection pool with a short close grace window
 *   so multiple terminal widgets (Chart, Book, Ticket, IntentWatcher, Tape) share one stream per URL
 *   and rapid symbol switches reuse warm sockets instead of reconnecting.
 * - `diffMids(rows, mids)`: Updates market mid/mark prices while preserving exact array and row object
 *   references whenever values are unchanged, preventing 110-market React render cascades.
 * - `quantizeQuoteNotional(notional)`: Buckets USD notional into ~0.5% steps so sub-cent mark ticks
 *   on Market orders do not spam background smart-route quote POSTs.
 * - `bytesToBase64Fast(raw)`: Chunked base64 encoder avoiding O(n^2) byte-by-byte string concatenation.
 */

export interface PooledEventSource {
  es: EventSource;
  release: () => void;
}

interface PoolEntry {
  es: EventSource;
  refs: number;
  closeTimer: ReturnType<typeof setTimeout> | null;
}

const ssePool = new Map<string, PoolEntry>();
const CLOSE_GRACE_MS = 180;

export function acquireEventSource(url: string): PooledEventSource {
  let entry = ssePool.get(url);
  if (entry && entry.es.readyState === EventSource.CLOSED) {
    if (entry.closeTimer) clearTimeout(entry.closeTimer);
    ssePool.delete(url);
    entry = undefined;
  }
  if (!entry) {
    entry = { es: new EventSource(url), refs: 0, closeTimer: null };
    ssePool.set(url, entry);
  } else if (entry.closeTimer) {
    clearTimeout(entry.closeTimer);
    entry.closeTimer = null;
  }
  entry.refs += 1;
  const es = entry.es;
  let released = false;
  return {
    es,
    release() {
      if (released) return;
      released = true;
      const cur = ssePool.get(url);
      if (!cur || cur.es !== es) return;
      cur.refs -= 1;
      if (cur.refs <= 0) {
        cur.closeTimer = setTimeout(() => {
          const latest = ssePool.get(url);
          if (latest && latest.es === es && latest.refs <= 0) {
            ssePool.delete(url);
            es.close();
          }
        }, CLOSE_GRACE_MS);
      }
    },
  };
}

export function diffMids<T extends { symbol: string; mid: number | null; mark: number | null }>(
  rows: T[],
  mids: Record<string, number>,
): T[] {
  if (!rows.length) return rows;
  let changed = false;
  const next = new Array<T>(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const m = mids[r.symbol];
    if (typeof m !== "number" || !Number.isFinite(m)) {
      next[i] = r;
      continue;
    }
    const nextMark = r.mark ?? m;
    if (r.mid === m && r.mark === nextMark) {
      next[i] = r;
    } else {
      changed = true;
      next[i] = { ...r, mid: m, mark: nextMark };
    }
  }
  return changed ? next : rows;
}

export function quantizeQuoteNotional(notional: number | null | undefined): number {
  if (notional == null || !Number.isFinite(notional) || !(notional > 0)) return 0;
  if (notional < 1) return Math.round(notional * 100) / 100;
  // ~0.5% logarithmic step: stable across live mark micro-ticks, immediate on real size edits
  const bucket = Math.round(Math.log(notional) * 200);
  return Number(Math.exp(bucket / 200).toPrecision(6));
}

export function bytesToBase64Fast(raw: Uint8Array): string {
  const len = raw.length;
  if (len === 0) return "";
  const CHUNK = 0x2000;
  if (len <= CHUNK) {
    return btoa(String.fromCharCode(...raw));
  }
  let bin = "";
  for (let i = 0; i < len; i += CHUNK) {
    bin += String.fromCharCode(...raw.subarray(i, Math.min(len, i + CHUNK)));
  }
  return btoa(bin);
}
