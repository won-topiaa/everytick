/**
 * The arithmetic of two movements the app uses wherever live data changes on screen, kept apart from React so it
 * can be tested:
 *
 *   a figure counts to its new value (Count)        a jump from 1,515 to 1,530 is read as "it went up", not as a
 *                                                   different number appearing
 *   a row slides to its new place (useFlip)         a list that reorders shows which row moved where, instead of
 *                                                   every row being repainted somewhere else
 *
 * Both are over in a moment (--t-data, --t-move) and neither runs for someone who asked for reduced motion, in a
 * tab nobody is looking at, or when it would say nothing (a change too small to see, a row that travels further
 * than the list is tall).
 */

/** fast off the mark, soft landing: the curve of --ease-out, near enough for a number */
export const easeOut = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

/** The figure to show `elapsed` ms into a count from `from` to `to` that takes `ms`. */
export function countAt(from: number, to: number, elapsed: number, ms: number): number {
  if (ms <= 0 || elapsed >= ms) return to;
  return from + (to - from) * easeOut(elapsed / ms);
}

/**
 * Is the change worth counting? Not from or to nothing, not when the two would be written the same anyway.
 * `same` compares the written forms (the caller's formatter), so "$1.2M" → "$1.2M" never animates.
 */
export function worthCounting(from: number | null | undefined, to: number | null | undefined, same: boolean): boolean {
  return from != null && to != null && Number.isFinite(from) && Number.isFinite(to) && from !== to && !same;
}

export interface Spot { x: number; y: number }
export interface FlipPlan {
  /** rows that are somewhere else now: where they should start from, relative to where they are */
  moved: { key: string; dx: number; dy: number }[];
  /** rows that were not there before */
  entered: string[];
}

/**
 * `before` and `after`: each row's place by its key. A row that travels further than `maxTravel` is not slid —
 * crossing the whole list tells nothing and covers the rows it flies over — it simply arrives like a new one.
 */
export function flipPlan(before: Map<string, Spot>, after: Map<string, Spot>, maxTravel: number): FlipPlan {
  const plan: FlipPlan = { moved: [], entered: [] };
  for (const [key, now] of after) {
    const was = before.get(key);
    if (!was) { plan.entered.push(key); continue; }
    const dx = was.x - now.x, dy = was.y - now.y;
    if (!dx && !dy) continue;
    if (Math.abs(dx) > maxTravel || Math.abs(dy) > maxTravel) { plan.entered.push(key); continue; }
    plan.moved.push({ key, dx, dy });
  }
  return plan;
}
