/**
 * The sizes a trader gives the terminal's panes by dragging the lines between them: the order book's width, the
 * ticket's width, the height of the table under the chart. One set for every market and every venue, kept in the
 * browser, so the window keeps its shape as its content changes.
 *
 * A size is only ever a number of pixels inside limits. The limits keep each pane usable and leave the chart at
 * least 320px wide and 240px high whatever the others are dragged to; a size that no longer fits the window
 * (the window got smaller) is cut back when it is used, not when it is stored.
 */
export type Pane = "book" | "ticket" | "blotter";
export type PaneSizes = Partial<Record<Pane, number>>;

export const PANE_LIMITS: Record<Pane, [number, number]> = { book: [200, 420], ticket: [280, 480], blotter: [96, 720] };
export const CHART_MIN_W = 320, CHART_MIN_H = 240;

/** what is around the pane right now: the row's width with the other side pane, or the column's height */
export interface Room { stageW?: number; otherW?: number; columnH?: number }

export function clampPane(pane: Pane, px: number, room: Room = {}): number {
  const [lo, hi] = PANE_LIMITS[pane];
  let max = hi;
  if (pane === "blotter") { if (room.columnH) max = Math.min(max, room.columnH - CHART_MIN_H); }
  else if (room.stageW) max = Math.min(max, room.stageW - (room.otherW || 0) - CHART_MIN_W);
  return Math.round(Math.max(lo, Math.min(Math.max(lo, max), Number.isFinite(px) ? px : lo)));
}

/** what was stored, with anything that is not a size inside the limits dropped */
export function readPanes(stored: string | null | undefined): PaneSizes {
  let raw: unknown = null;
  try { raw = stored ? JSON.parse(stored) : null; } catch { return {}; }
  if (!raw || typeof raw !== "object") return {};
  const out: PaneSizes = {};
  for (const pane of Object.keys(PANE_LIMITS) as Pane[]) {
    const v = (raw as Record<string, unknown>)[pane];
    if (typeof v === "number" && Number.isFinite(v) && v >= PANE_LIMITS[pane][0] && v <= PANE_LIMITS[pane][1]) out[pane] = Math.round(v);
  }
  return out;
}
