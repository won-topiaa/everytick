/**
 * When a trader's account is read again. Pure: the store (features/perps/accountstore.ts) only keeps the clock.
 *
 * - On screen it is read every 3 s. Each reading that finds nothing changed costs a few bytes (the route answers
 *   { same: true } to a fingerprint), so the cadence is set by how stale a position may look, not by its cost.
 *   It was 8 s in five places and 5, 10, 12 and 15 s in four more, each on its own clock, so the ticket and the
 *   positions under it could disagree for seconds.
 * - With the page hidden it is read every 30 s, enough to be right when the trader comes back.
 * - After the trader does something (an order, a close, a deposit) it is read at once and again at 0.6 s, 2 s and
 *   5 s: an order lands in about a slot, and its fill is in the account by the second or third of these.
 * - When readings fail the wait doubles up to 15 s, and goes back to 3 s on the first that succeeds.
 */
export const POLL_MS = 3000, HIDDEN_MS = 30_000, MAX_BACKOFF_MS = 15_000;
export const AFTER_ACTION_MS = [0, 600, 2000, 5000] as const;

export function nextReadIn(o: { visible: boolean; failures: number }): number {
  if (!o.visible) return HIDDEN_MS;
  return o.failures > 0 ? Math.min(MAX_BACKOFF_MS, POLL_MS * 2 ** Math.min(o.failures, 4)) : POLL_MS;
}
