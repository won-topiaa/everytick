/**
 * What a trader can do to an open position from its row, said before it is done: how much a close closes, and
 * whether exit prices make sense for the side. Pure; the row is features/perps/AccountBlock.tsx.
 * (Responsibility: an action that moves money says exactly what it will do on the button that does it.)
 */
export interface ActPos { symbol: string; side: "long" | "short"; size: number; entry: number; mark: number | null; pnl: number | null }

export const CLOSE_PARTS = [0.25, 0.5, 1] as const;

// (a market that trades in hundreds has a negative count of places: clamped, or toFixed throws)
const trim = (n: number, dp: number) => { const d = Math.max(0, Math.min(20, Math.floor(dp) || 0)); return Number(n.toFixed(d)).toLocaleString("en-US", { maximumFractionDigits: d }); };

/** The amount a close of this fraction closes, floored to the market's size step; 0 when it is below one step. */
export function closeAmount(size: number, fraction: number, decimals: number): number {
  const abs = Math.abs(size);
  if (fraction >= 1) return abs;
  const step = Math.pow(10, -Math.max(0, decimals));
  return +(Math.floor((abs * fraction) / step + 1e-9) * step).toFixed(Math.max(0, decimals));
}

/** The button's words, and the profit or loss the close would take at the mark (null when it cannot be told). */
export function closeWords(p: ActPos, fraction: number, decimals: number): { label: string; takes: number | null; can: boolean } {
  const amount = closeAmount(p.size, fraction, decimals);
  if (!(amount > 0)) return { label: "Too small to close in part", takes: null, can: false };
  const part = fraction >= 1 ? "Close all" : "Close " + Math.round(fraction * 100) + "%";
  return { label: part + ": " + trim(amount, Math.max(0, decimals)) + " " + p.symbol + " at market", takes: p.pnl != null ? p.pnl * (amount / Math.abs(p.size)) : null, can: true };
}

/**
 * A close that rests at a price (reduce-only limit): a long sells at or above it, a short buys at or below it. A price
 * on the wrong side of the mark would fill at once like a market close, so it is said rather than refused; the words
 * carry what it would take there. Null price: nothing typed yet.
 */
export function limitCloseWords(p: ActPos, fraction: number, decimals: number, price: number | null): { label: string; takes: number | null; can: boolean; now: boolean } {
  const amount = closeAmount(p.size, fraction, decimals);
  if (!(amount > 0)) return { label: "Too small to close in part", takes: null, can: false, now: false };
  if (price === null || !Number.isFinite(price) || price <= 0) return { label: "Type a price to close at", takes: null, can: false, now: false };
  const ref = p.mark ?? p.entry;
  const now = p.side === "long" ? price <= ref : price >= ref;
  const part = fraction >= 1 ? "Close all" : "Close " + Math.round(fraction * 100) + "%";
  const sign = p.size >= 0 ? 1 : -1;
  return { label: part + ": " + (p.side === "long" ? "sell " : "buy ") + trim(amount, Math.max(0, decimals)) + " " + p.symbol + " at " + price.toLocaleString("en-US", { maximumFractionDigits: 8 }), takes: (price - p.entry) * amount * sign, can: true, now };
}

/** A typed price as a number: commas and spaces allowed; null for nothing typed, NaN for something that is not a price. */
export function priceIn(text: string): number | null {
  const t = text.replace(/[,\s$]/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : NaN;
}

/**
 * Do these exits make sense? A long takes profit above the price and stops below it; a short the other way round.
 * The price they are judged against is the mark (the entry when there is no mark). Null: fine.
 */
export function exitProblem(p: ActPos, tp: number | null, sl: number | null): string | null {
  if (tp === null && sl === null) return "Type a take-profit or a stop price.";
  if (Number.isNaN(tp) || Number.isNaN(sl)) return "That is not a price.";
  const ref = p.mark ?? p.entry;
  const long = p.side === "long";
  if (tp !== null && (long ? tp <= ref : tp >= ref)) return "Take profit has to be " + (long ? "above" : "below") + " the price now for a " + p.side + ".";
  if (sl !== null && (long ? sl >= ref : sl <= ref)) return "The stop has to be " + (long ? "below" : "above") + " the price now for a " + p.side + ": as typed it would close the position at once.";
  return null;
}

/** What setting these exits would take or lose at their prices, for the line under the fields. */
export function exitOutcome(p: ActPos, price: number): number {
  return (price - p.entry) * p.size;
}
