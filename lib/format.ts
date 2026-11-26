
const formatters = new Map<string, Intl.NumberFormat>();
/**
 * `n.toLocaleString("en-US", opts)` without building a formatter per call (that was most of the
 * terminal's idle CPU: every book and price tick re-formats hundreds of numbers).
 */
/**
 * A count of decimal places that a number format accepts. A market's size step can be coarser than one unit (PUMP
 * and kPEPE trade in hundreds: baseLotsDecimals is −2), and a negative count handed to toLocaleString or toFixed
 * throws a RangeError: the Positions block did that on its first row and took the whole terminal down with it for
 * any wallet holding such a position (found with the test wallet, 18 Nov 2026).
 */
export function places(dp: number | null | undefined): number {
  return Number.isFinite(dp as number) ? Math.max(0, Math.min(20, Math.floor(dp as number))) : 0;
}

export function loc(n: number, opts: Intl.NumberFormatOptions = {}): string {
  if (opts.minimumFractionDigits != null || opts.maximumFractionDigits != null) {
    const lo = opts.minimumFractionDigits != null ? places(opts.minimumFractionDigits) : undefined, hi = opts.maximumFractionDigits != null ? Math.max(places(opts.maximumFractionDigits), lo ?? 0) : undefined;
    if (lo !== opts.minimumFractionDigits || hi !== opts.maximumFractionDigits) opts = { ...opts, minimumFractionDigits: lo, maximumFractionDigits: hi };
  }
  const key = (opts.minimumFractionDigits ?? "") + "/" + (opts.maximumFractionDigits ?? "");
  let f = formatters.get(key);
  if (!f) {
    try { f = new Intl.NumberFormat("en-US", opts); } catch { return String(n); }
    formatters.set(key, f);
  }
  return f.format(n);
}

export const dash = "—";

export function finite(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

export function dpFor(price: number) {
  if (!finite(price)) return 2;
  const a = Math.abs(price);
  if (a >= 1000) return 2;
  if (a >= 100) return 2;
  if (a >= 1) return 2;
  if (a >= 0.1) return 4;
  if (a >= 0.01) return 5;
  return 6;
}

export function px(n: number | null | undefined, dp = 2) {
  if (!finite(n)) return dash;
  return loc(n, { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

export function qty(n: number | null | undefined, dp = 2) {
  if (!finite(n)) return dash;
  const a = Math.abs(n);
  const d = a >= 1000 ? 2 : a >= 1 ? 2 : a >= 0.01 ? 4 : 6;
  return loc(n, { maximumFractionDigits: Math.max(d, dp) });
}

export function usd(n: number | null | undefined, dp = 2) {
  if (!finite(n)) return dash;
  const sign = n < 0 ? "−" : "";
  return sign + "$" + loc(Math.abs(n), { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

export function compactUsd(n: number | null | undefined) {
  if (!finite(n)) return dash;
  const sign = n < 0 ? "−" : "";
  return sign + "$" + COMPACT.format(Math.abs(n));
}

/** A count of tokens in short form: 14.9K, 1.7B. */
export function compact(n: number | null | undefined) {
  if (!finite(n)) return dash;
  return (n < 0 ? "−" : "") + COMPACT.format(Math.abs(n));
}

export function signed(n: number | null | undefined, dp = 2) {
  if (!finite(n)) return dash;
  const body = loc(Math.abs(n), { minimumFractionDigits: dp, maximumFractionDigits: dp });
  if (n > 0) return "+" + body;
  if (n < 0) return "−" + body;
  return body;
}

export function pctFromFrac(frac: number | null | undefined, dp = 2) {
  if (!finite(frac)) return dash;
  const v = frac * 100;
  const body = Math.abs(v).toFixed(dp) + "%";
  if (v > 0) return "+" + body;
  if (v < 0) return "−" + body;
  return body;
}

export function fundingText(n: number | null | undefined) {
  if (!finite(n)) return dash;
  const body = Math.abs(n).toFixed(4) + "%";
  if (n > 0) return "+" + body;
  if (n < 0) return "−" + body;
  return body;
}

export function bookQty(n: number | null | undefined) {
  if (!finite(n)) return dash;
  const a = Math.abs(n);
  if (a >= 10_000) return loc(n, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  if (a >= 1_000) return loc(n, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  if (a >= 1) return loc(n, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (a >= 0.01) return loc(n, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  return loc(n, { minimumFractionDigits: 4, maximumFractionDigits: 4 });
}

export function clock(total: number) {
  const s = Math.max(0, Math.floor(total));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return [h, m, ss].map((x) => String(x).padStart(2, "0")).join(":");
}

export function shortKey(key: string) {
  if (!key || key.length < 8) return key || dash;
  return key.slice(0, 4) + "…" + key.slice(-4);
}

export function lotsToSize(lots: string | number | null | undefined, decimals: number) {
  const n = typeof lots === "string" ? Number(lots) : lots;
  if (!finite(n)) return null;
  // decimals can be negative (one lot = 10, 100... units), so no clamping
  return n / Math.pow(10, decimals || 0);
}

/** built once: constructing an Intl.NumberFormat per call was the single hottest function when rendering pages */
const COMPACT = new Intl.NumberFormat("en-US", { notation: "compact", minimumFractionDigits: 1, maximumFractionDigits: 1 });
