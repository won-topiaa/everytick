export interface SubscriptionStreamOptions {
  /** Byte ceiling before ReadableStream desiredSize drops <= 0 (default 256 KB per client). */
  highWaterMarkBytes?: number;
  /** Optional pull hook invoked immediately by the runtime when the consumer drains (desiredSize > 0). */
  onPull?: (controller: ReadableStreamDefaultController<Uint8Array>) => void;
}

export interface SseSendOptions {
  /** Droppable real-time frames are skipped when the client buffer is full (default true). */
  droppable?: boolean;
  /** Latest-wins conflation key (e.g. "book", "mids", "stats"): only the newest frame is held while backpressured. */
  conflateKey?: string;
}

export interface SseJsonOptions extends SseSendOptions {
  id?: number | string;
  event?: string;
}

export interface SseStreamOptions extends SubscriptionStreamOptions {
  /** Evict a client whose buffer stays full continuously for this long (default 15 s). */
  maxStallMs?: number;
  /** Evict a client after this many consecutive backpressure drops (default 200). */
  maxConsecutiveDrops?: number;
  /** Interval to check whether backpressure cleared and flush conflated latest frames (default 250 ms). */
  drainIntervalMs?: number;
}

export interface SseSender {
  send(frame: Uint8Array, opts?: SseSendOptions): boolean;
  sendJson(payload: unknown, opts?: SseJsonOptions): boolean;
  ping(frame?: Uint8Array): boolean;
  close(): void;
  readonly closed: boolean;
  readonly drops: number;
}

export interface SseMetrics {
  activeStreams: number;
  totalStreams: number;
  backpressureDrops: number;
  conflatedFlushes: number;
  slowClientDisconnects: number;
}

const g = globalThis as unknown as { __etSseMetrics?: SseMetrics; __etSseClosers?: Set<() => void> };
function closersStore(): Set<() => void> {
  if (!g.__etSseClosers) g.__etSseClosers = new Set();
  return g.__etSseClosers;
}
/** Cleanly close every active SSE stream (used during graceful SIGTERM shutdown so clients reconnect via Last-Event-ID). */
export function closeAllSseStreams(): number {
  const set = closersStore();
  const list = [...set];
  set.clear();
  for (const fn of list) {
    try { fn(); } catch { /* ignore */ }
  }
  return list.length;
}
function metricsStore(): SseMetrics {
  if (!g.__etSseMetrics) {
    g.__etSseMetrics = {
      activeStreams: 0,
      totalStreams: 0,
      backpressureDrops: 0,
      conflatedFlushes: 0,
      slowClientDisconnects: 0,
    };
  }
  return g.__etSseMetrics;
}

export function sseMetrics(): SseMetrics {
  return { ...metricsStore() };
}

export function resetSseMetricsForTests() {
  const m = metricsStore();
  m.activeStreams = 0;
  m.totalStreams = 0;
  m.backpressureDrops = 0;
  m.conflatedFlushes = 0;
  m.slowClientDisconnects = 0;
}

const DEFAULT_HWM = 256 * 1024;
const DEFAULT_PING = new TextEncoder().encode(": ping\n\n");
const sharedEncoder = new TextEncoder();

/** A client may close the request or cancel its response reader. Either releases the same subscription. */
export function subscriptionStream(
  signal: AbortSignal,
  subscribe: (controller: ReadableStreamDefaultController<Uint8Array>) => () => void,
  opts?: SubscriptionStreamOptions,
) {
  let stop: (() => void) | undefined;
  const highWaterMark = opts?.highWaterMarkBytes ?? DEFAULT_HWM;
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        if (signal.aborted) {
          controller.close();
          return;
        }
        const unsubscribe = subscribe(controller);
        const abort = () => {
          stop?.();
          try { controller.close(); } catch { /* already closed */ }
        };
        stop = () => {
          stop = undefined;
          signal.removeEventListener("abort", abort);
          unsubscribe();
        };
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      },
      pull(controller) {
        opts?.onPull?.(controller);
      },
      cancel() {
        stop?.();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark }),
  );
}

/**
 * Backpressure-guarded SSE stream.
 * Checks controller.desiredSize on every enqueue:
 *  - When desiredSize <= 0, droppable frames are dropped (latest frame kept per conflateKey, capped at 16 keys).
 *  - When the consumer drains (desiredSize > 0), conflated latest frames flush automatically.
 *  - Clients stalled beyond maxStallMs or maxConsecutiveDrops are cleanly closed and unsubscribed so slow browsers
 *    cannot grow server RSS or trigger GC stalls.
 */
export function sseStream(
  signal: AbortSignal,
  setup: (sender: SseSender) => () => void,
  opts?: SseStreamOptions,
) {
  const hwm = Math.max(1024, opts?.highWaterMarkBytes ?? DEFAULT_HWM);
  const maxStallMs = Math.max(50, opts?.maxStallMs ?? 15_000);
  const maxConsecutiveDrops = Math.max(2, opts?.maxConsecutiveDrops ?? 200);
  const drainIntervalMs = Math.max(20, opts?.drainIntervalMs ?? 250);

  let onDrainPull: (() => void) | undefined;
  return subscriptionStream(
    signal,
    (controller) => {
      const m = metricsStore();
      m.activeStreams += 1;
      m.totalStreams += 1;

      let closed = false;
      let stalledSince = 0;
      let consecutiveDrops = 0;
      let totalDrops = 0;
      let drainTimer: ReturnType<typeof setInterval> | null = null;
      let userUnsub: (() => void) | undefined;
      const conflated = new Map<string, Uint8Array>();

      const clearDrain = () => {
        if (drainTimer) {
          clearInterval(drainTimer);
          drainTimer = null;
        }
      };

      let registeredCloser: (() => void) | null = null;
      const release = () => {
        if (closed) return;
        closed = true;
        if (registeredCloser) { closersStore().delete(registeredCloser); registeredCloser = null; }
        clearDrain();
        conflated.clear();
        m.activeStreams = Math.max(0, m.activeStreams - 1);
        const fn = userUnsub;
        userUnsub = undefined;
        try { fn?.(); } catch { /* ignore cleanup error */ }
      };

      const close = () => {
        if (closed) return;
        release();
        try { controller.close(); } catch { /* already closed */ }
      };
      registeredCloser = close;
      closersStore().add(close);

      const flushConflated = () => {
        if (closed || !conflated.size) return;
        for (const [k, f] of conflated) {
          const ds = controller.desiredSize;
          if (ds === null) { close(); return; }
          if (ds <= 0) return;
          conflated.delete(k);
          try {
            controller.enqueue(f);
            m.conflatedFlushes += 1;
          } catch {
            close();
            return;
          }
        }
        if (!conflated.size) clearDrain();
      };

      const ensureDrain = () => {
        if (drainTimer || closed) return;
        drainTimer = setInterval(() => {
          if (closed) { clearDrain(); return; }
          const ds = controller.desiredSize;
          if (ds === null) { close(); return; }
          if (ds > 0) {
            stalledSince = 0;
            consecutiveDrops = 0;
            flushConflated();
            if (!conflated.size) clearDrain();
            return;
          }
          if (stalledSince > 0 && Date.now() - stalledSince >= maxStallMs) {
            m.slowClientDisconnects += 1;
            close();
          }
        }, drainIntervalMs);
        drainTimer.unref?.();
      };

      const send = (frame: Uint8Array, sendOpts?: SseSendOptions): boolean => {
        if (closed) return false;
        const ds = controller.desiredSize;
        if (ds === null) {
          close();
          return false;
        }
        const droppable = sendOpts?.droppable !== false;
        const key = sendOpts?.conflateKey;

        if (ds <= 0) {
          const now = Date.now();
          if (!stalledSince) stalledSince = now;
          // Critical control frames (e.g. initial hello or bounded replay) still enforce a strict 2x memory ceiling.
          if (!droppable && ds > -hwm && now - stalledSince < maxStallMs) {
            try {
              controller.enqueue(frame);
              return true;
            } catch {
              close();
              return false;
            }
          }
          consecutiveDrops += 1;
          totalDrops += 1;
          m.backpressureDrops += 1;
          if (key) {
            if (conflated.has(key)) conflated.delete(key);
            if (conflated.size >= 16) {
              const oldest = conflated.keys().next().value;
              if (oldest !== undefined) conflated.delete(oldest);
            }
            conflated.set(key, frame);
          }
          if (now - stalledSince >= maxStallMs || consecutiveDrops >= maxConsecutiveDrops) {
            m.slowClientDisconnects += 1;
            close();
            return false;
          }
          ensureDrain();
          return false;
        }

        // Consumer is keeping up: reset stall counters and flush any conflated state first.
        stalledSince = 0;
        consecutiveDrops = 0;
        if (key && conflated.has(key)) conflated.delete(key);
        if (conflated.size) flushConflated();
        if (closed) return false;

        try {
          controller.enqueue(frame);
          return true;
        } catch {
          close();
          return false;
        }
      };

      const sendJson = (payload: unknown, jsonOpts?: SseJsonOptions): boolean => {
        if (closed) return false;
        let prefix = "";
        if (jsonOpts?.id !== undefined) prefix += `id: ${jsonOpts.id}\n`;
        if (jsonOpts?.event) prefix += `event: ${jsonOpts.event}\n`;
        return send(sharedEncoder.encode(`${prefix}data: ${JSON.stringify(payload)}\n\n`), jsonOpts);
      };

      const ping = (frame: Uint8Array = DEFAULT_PING): boolean => send(frame, { droppable: true });

      const sender: SseSender = {
        send,
        sendJson,
        ping,
        close,
        get closed() { return closed; },
        get drops() { return totalDrops; },
      };

      onDrainPull = () => {
        if (closed) return;
        const ds = controller.desiredSize;
        if (ds !== null && ds > 0) {
          stalledSince = 0;
          consecutiveDrops = 0;
          flushConflated();
        }
      };

      userUnsub = setup(sender);
      if (closed) {
        const fn = userUnsub;
        userUnsub = undefined;
        try { fn?.(); } catch { /* ignore */ }
      }
      return release;
    },
    { highWaterMarkBytes: hwm, onPull: () => onDrainPull?.() },
  );
}
