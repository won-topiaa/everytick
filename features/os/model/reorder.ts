/**
 * Putting a tab somewhere else in its row by dragging it. The row is read once when the drag starts (where each
 * tab begins and how wide it is); from then on everything is arithmetic on those numbers and on how far the held
 * tab has been moved, so the tabs can be shifted with transforms and nothing is measured while the finger moves.
 *
 * The held tab takes a neighbour's place once its leading edge has passed that neighbour's middle: its left edge
 * going left, its right edge going right. (By its own middle, a wide tab brought to the very start of the row
 * never got past a narrow first tab: its middle was still to the right of the other's.) The tabs between where
 * it came from and where it will land step aside by its width (and the gap), so the row always shows the order
 * it will have when the tab is let go. Pure.
 */
export function move<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= list.length) return list;
  const out = list.slice(), [item] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(out.length, to)), 0, item);
  return out;
}
/** the place the held tab would take: `lefts` and `widths` of the tabs at rest, `from` the held one, `dx` how far it is moved */
export function landing(lefts: number[], widths: number[], from: number, dx: number): number {
  const left = lefts[from] + dx, right = left + widths[from];
  let to = from;
  if (dx < 0) { for (let i = from - 1; i >= 0; i--) if (left < lefts[i] + widths[i] / 2) to = i; else break; }
  else if (dx > 0) { for (let i = from + 1; i < lefts.length; i++) if (right > lefts[i] + widths[i] / 2) to = i; else break; }
  return to;
}
/** how far tab `i` steps aside while the tab from `from` is held over place `to`; `span`: the held tab's width and the gap */
export function aside(i: number, from: number, to: number, span: number): number {
  if (i === from) return 0;
  if (from < to && i > from && i <= to) return -span;
  if (from > to && i >= to && i < from) return span;
  return 0;
}
/** where the held tab comes to rest once let go, as a shift from where it started (so the last frame is its new place) */
export function settle(lefts: number[], widths: number[], from: number, to: number, gap: number): number {
  let x = 0;
  if (to > from) for (let i = from + 1; i <= to; i++) x += widths[i] + gap;
  else for (let i = to; i < from; i++) x -= widths[i] + gap;
  return x;
}
