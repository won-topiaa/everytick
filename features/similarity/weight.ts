/**
 * The Matches panel's shape weight (percent; the state gets the rest). Owner, 3 Dec 2026: "remember the weight, but
 * show the default again when I leave the site and come back; default shape 80 / state 20".
 *
 * Kept in this module only, not in storage: it lasts while the page stays open (every chart's panel, a panel closed
 * and opened again, another market or interval) and a new visit or a reload starts at the default.
 */
export const DEFAULT_SHAPE = 80;
let last = DEFAULT_SHAPE;

/** the weight a panel opens with: the last one chosen since the page was opened, else the default */
export const shapeWeight = () => last;
/** remember a chosen weight (0-100 in steps of 10; anything else is left out) */
export function rememberShape(percent: number) {
  if (Number.isInteger(percent) && percent >= 0 && percent <= 100 && percent % 10 === 0) last = percent;
  return last;
}
