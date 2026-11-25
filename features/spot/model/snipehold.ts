/**
 * A list that keeps still under the hand.
 *
 * The launch board reorders every couple of seconds, and a row that slides away the moment one reaches for its
 * Buy button gets the wrong token bought. While the pointer is over a stage, or a finger is on it, the stage is
 * held: the rows that were there stay where they were — with their figures still updating — and what arrived in
 * the meantime waits and is counted. Letting go lets the list catch up in one move.
 */
export interface Held<T> { rows: T[]; waiting: number }

/**
 * `held`: the rows as they stood when the hand arrived. `fresh`: the newest list.
 * Each held row is shown with its newest data if it is still listed, and as it last was if it has dropped out
 * (it must not vanish from under a finger). `waiting` counts the rows that are new since.
 */
export function heldRows<T extends { mint: string }>(held: T[], fresh: T[]): Held<T> {
  const now = new Map(fresh.map((t) => [t.mint, t]));
  const kept = new Set(held.map((t) => t.mint));
  let waiting = 0;
  for (const t of fresh) if (!kept.has(t.mint)) waiting++;
  return { rows: held.map((t) => now.get(t.mint) || t), waiting };
}

/** The amounts a tap buys with, in SOL, and the one a new visitor starts on. */
export const SNIPE_SOL = [0.1, 0.25, 0.5, 1];
export const SNIPE_DEFAULT = 0.25;
export function snipeAmount(saved: string | null | undefined): number {
  const v = Number(saved);
  return SNIPE_SOL.includes(v) ? v : SNIPE_DEFAULT;
}

/**
 * A tap on a token scored high risk does not buy: it asks once more, and the second tap within `windowMs` buys.
 * Returns whether this tap is the confirming one.
 */
export function confirmsRisk(risk: number, armedAt: number | null, now: number, windowMs = 3000): boolean {
  if (risk < 60) return true;
  return armedAt != null && now - armedAt <= windowMs;
}
