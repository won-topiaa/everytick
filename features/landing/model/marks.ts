/**
 * The front page's row of markets, as words: how a price and a day's change are written. Pure (tested).
 */
export interface FrontMark { s: string; n: string; p: number; c: number | null; dp?: number }

/** A price the way a trader reads it: thousands grouped, the market's own decimals up to 4 (fewer for big prices). */
export function priceText(p: number, dp?: number): string {
  const d = p >= 1000 ? Math.min(dp ?? 2, 2) : p >= 1 ? Math.min(dp ?? 2, 4) : Math.min(Math.max(dp ?? 4, 4), 6);
  return p.toLocaleString("en-US", { minimumFractionDigits: p >= 10_000 ? 0 : d, maximumFractionDigits: p >= 10_000 ? 0 : d });
}
/** The day's change (a fraction) as a signed percentage, one decimal; nothing when unknown. */
export function changeText(c: number | null): string {
  if (c == null || !Number.isFinite(c)) return "";
  const v = c * 100, r = Math.round(v * 10) / 10;
  return (r > 0 ? "+" : r < 0 ? "−" : "") + Math.abs(r).toFixed(1) + "%";
}
/** Which way a price moved since the last reading: 1 up, -1 down, 0 unchanged or new. */
export const moved = (prev: number | undefined, next: number) => (prev == null || prev === next ? 0 : next > prev ? 1 : -1);
