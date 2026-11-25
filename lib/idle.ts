/**
 * Run something once the page has a quiet moment, and in any case within `withinMs`. For work that makes a later
 * touch answer at once (building a sheet before it is opened, starting a large script) but must not compete with
 * what the page is showing now. Returns the way to call it off.
 */
export function whenIdle(run: () => void, withinMs: number): () => void {
  const w = window as unknown as { requestIdleCallback?: (cb: () => void, o: { timeout: number }) => number; cancelIdleCallback?: (h: number) => void };
  if (w.requestIdleCallback) { const h = w.requestIdleCallback(run, { timeout: withinMs }); return () => w.cancelIdleCallback?.(h); }
  const t = window.setTimeout(run, Math.min(withinMs, 600));
  return () => clearTimeout(t);
}
