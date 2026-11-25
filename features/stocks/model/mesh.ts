import { amountText } from "../../../lib/amount.ts";
/**
 * StockMesh answers in exact integers: exposure in underlying shares as Q32 (shares × 2^32, floored), amounts in
 * token atoms. These turn them into what a trader reads, without floating error creeping into what is compared.
 */
export const Q32 = 4294967296;
/** shares from a Q32 exposure string ("276161368" → 0.0643) */
export function sharesOfQ32(q: string | null | undefined): number | null {
  if (!q || !/^\d{1,20}$/.test(q)) return null;
  return Number(BigInt(q)) / Q32;
}
/** the price per share a quote implies: dollars in over shares out */
export function pricePerShare(usdIn: number, sharesOut: number | null): number | null {
  return sharesOut && sharesOut > 0 && usdIn > 0 ? usdIn / sharesOut : null;
}
/** a share count the way a broker shows it: up to 6 decimals, no trailing zeros */
export function sharesText(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 2 : 6 });
}
/** an order's phase in words (xtxc's lifecycle: PREPARED → SUBMITTED → FINALIZED → RECONCILED, or a failure) */
export function phaseWords(phase: string): { text: string; done: boolean; failed: boolean } {
  switch (phase) {
    case "RECONCILED": return { text: "Filled and checked against the chain", done: true, failed: false };
    case "FINALIZED": return { text: "Landed; checking what arrived", done: false, failed: false };
    case "SUBMITTED": case "UNKNOWN": return { text: "Sent; waiting for the chain", done: false, failed: false };
    case "PREPARED": return { text: "Waiting for your signature", done: false, failed: false };
    case "PREFLIGHT_REJECTED": return { text: "Refused before sending: the market moved past your limit. Nothing was spent.", done: true, failed: true };
    case "EXPIRED_UNSENT": case "EXPIRED_NO_FILL": return { text: "Expired without filling. Nothing was spent but the network fee, if it was sent.", done: true, failed: true };
    case "FAILED": return { text: "Failed on chain; the minimum you set was not met. Only the network fee was spent.", done: true, failed: true };
    default: return { text: phase, done: false, failed: false };
  }
}

/**
 * An amount as the decimal string StockMesh reads, from what was typed: digits and one point, cut (never rounded up)
 * to the places the asset carries. Number() would turn 0.0000001 into "1e-7" and a 7th USDC place into a refusal.
 * Null when nothing positive is left.
 */
export function decimalText(typed: string, places: number): string | null {
  const m = /^(\d*)(?:\.(\d*))?$/.exec(amountText(typed) ?? "x");
  if (!m) return null;
  const whole = (m[1] || "0").replace(/^0+(?=\d)/, ""), frac = (m[2] || "").slice(0, places).replace(/0+$/, "");
  const out = frac ? whole + "." + frac : whole;
  return /[1-9]/.test(out) ? out : null;
}
/** a holding's exact amount from its atoms ("1234567", 6 → "1.234567"), so "sell all" sells all, to the last atom */
export function atomsText(atoms: string, decimals: number): string {
  const a = BigInt(atoms), d = 10n ** BigInt(decimals);
  const frac = (a % d).toString().padStart(decimals, "0").replace(/0+$/, "");
  return (a / d).toString() + (frac ? "." + frac : "");
}
