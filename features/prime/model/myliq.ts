/**
 * "My liq" in a chart's Layers menu (owner, 2 Dec 2026: "let me turn My liq on and off from the Layers menu"): the
 * liquidation lines of one's own Prime positions (features/spot/useSpotBag.ts, `prime-liq:<position>`). On unless
 * turned off; the choice is kept in this browser for every chart.
 */
import type { LayerKey } from "../../charts/ChartPane";

export const MY_LIQ_KEY = "et-chart-my-liq";
export const MY_LIQ_CHIP: [LayerKey, string] = ["liq", "My liq"];

export const isMyLiqLine = (id: string) => id.startsWith("prime-liq:");

/** the lines a chart draws: one's liquidation lines only while "My liq" is on */
export function withMyLiq<T extends { id: string }>(lines: T[], on: boolean): T[] {
  return on ? lines : lines.filter((l) => !isMyLiqLine(l.id));
}
