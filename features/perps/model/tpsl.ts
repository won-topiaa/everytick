/**
 * Take-profit and stop-loss as what they are worth, beside their prices (trade.xyz's ticket: "TP price | Gain",
 * "SL price | Loss", in dollars or percent). The percent is of the margin put up — the return on it — so at 10× a 1%
 * move is 10%, which is what a trader with leverage means by "10% gain".
 *
 * `dir` is +1 for a long, −1 for a short; `sign` is +1 for the take-profit (a gain), −1 for the stop (a loss).
 * Both directions are written here so the field typed in and the field shown always agree.
 */
export type GainUnit = "usd" | "pct";

/**
 * What reaching `target` is worth in the unit, or null when it cannot be said. Without `sign`, the size of the move
 * (always positive). With it, signed the way its field reads: a take profit (+1) as a gain, a stop (−1) as a loss,
 * so a price on the wrong side shows negative instead of passing for what it is not (a "gain" below a long's entry).
 */
export function worthAt(target: number, entry: number, base: number, leverage: number, dir: 1 | -1, unit: GainUnit, sign?: 1 | -1): number | null {
  if (!(target > 0) || !(entry > 0)) return null;
  const v = unit === "usd" ? (base > 0 ? (target - entry) * dir * base : null) : leverage > 0 ? (target / entry - 1) * dir * leverage * 100 : null;
  return v == null ? null : sign ? v * sign : Math.abs(v);
}

/** The price at which the position gains (`sign` +1) or loses (`sign` −1) `amount` in the unit; null when it cannot. */
export function priceAt(amount: number, sign: 1 | -1, entry: number, base: number, leverage: number, dir: 1 | -1, unit: GainUnit): number | null {
  if (!(amount > 0) || !(entry > 0)) return null;
  const move = unit === "usd" ? (base > 0 ? amount / base : NaN) : leverage > 0 ? (entry * amount) / 100 / leverage : NaN;
  const p = entry + sign * dir * move;
  return Number.isFinite(p) && p > 0 ? p : null;
}
