/**
 * What listed options say about an asset, cut down to what fits beside a chart: at most seven figures and one
 * sentence. The full view (strike ladder, gamma profile, smile) stays where it is; the levels themselves belong on
 * the price chart. Everything here is worked out from the same snapshot the full view uses (features/asset/model/options/math.ts).
 *
 * Distances are measured from `ref`, the price the person is trading at (the perp's mark when there is one, the
 * options' own underlying otherwise).
 */
import type { Levels } from "./options/math";

export interface OptRow { key: "move" | "iv" | "pc" | "pain" | "call" | "put" | "flip"; label: string; value: string; note: string; tone: "up" | "down" | "" }

/** a price level: whole numbers stay whole, small prices keep their decimals */
export function level(n: number, ref = n): string {
  const r = Math.abs(ref);
  const whole = Math.abs(n - Math.round(n)) < 1e-6 && r >= 10;
  const dp = whole || r >= 1000 ? 0 : r >= 100 ? 1 : r >= 1 ? 2 : 4;
  return n.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
const away = (v: number, ref: number) => { const p = (v / ref - 1) * 100; return (p >= 0 ? "+" : "−") + Math.abs(p).toFixed(1) + "%"; };
/** "2026-11-27" → "27 Nov" */
export function expiryDay(exp: string | null): string {
  if (!exp) return "";
  const d = new Date(exp + "T00:00:00Z");
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) : exp;
}

/** The expiries offered as chips: the five with the most open interest that are at least a day away, plus the headline one. */
export function expiryChips(l: Pick<Levels, "expiries" | "major">): string[] {
  const top = [...l.expiries].filter((e) => e.days >= 1).sort((a, b) => b.oi - a.oi).slice(0, 5).map((e) => e.exp);
  if (l.major && !top.includes(l.major)) top.push(l.major);
  return top.sort();
}

type Read = Pick<Levels, "spot" | "callWall" | "putWall" | "flip" | "major" | "maxPain" | "move" | "atmIv" | "pcOi">;

export function optionRows(l: Read, ref: number | null): OptRow[] {
  const at = ref != null && ref > 0 ? ref : l.spot;
  const rows: OptRow[] = [];
  const by = expiryDay(l.major);
  if (l.move > 0 && at > 0) rows.push({ key: "move", label: "Move priced in" + (by ? " by " + by : ""), value: "±" + ((l.move / at) * 100).toFixed(1) + "%", note: "±" + level(l.move, at), tone: "" });
  if (l.atmIv > 0) rows.push({ key: "iv", label: "Implied volatility", value: (l.atmIv * 100).toFixed(1) + "%", note: "a year, at the money", tone: "" });
  if (l.pcOi != null && l.pcOi > 0) rows.push({ key: "pc", label: "Puts per call", value: l.pcOi.toFixed(2), note: "open interest", tone: "" });
  if (l.maxPain != null && at > 0) rows.push({ key: "pain", label: "Max pain", value: level(l.maxPain, at), note: away(l.maxPain, at), tone: "" });
  if (l.callWall != null && at > 0) rows.push({ key: "call", label: "Call wall", value: level(l.callWall, at), note: away(l.callWall, at), tone: "up" });
  if (l.putWall != null && at > 0) rows.push({ key: "put", label: "Put wall", value: level(l.putWall, at), note: away(l.putWall, at), tone: "down" });
  if (l.flip != null && at > 0) rows.push({ key: "flip", label: "Gamma flip", value: level(l.flip, at), note: at >= l.flip ? "price is above it" : "price is below it", tone: "" });
  return rows;
}

/**
 * One sentence: the move the market is paying for, which side of the gamma flip the price is on and what that
 * does to moves, and where the open interest sits. Parts that have no figure are left out, not guessed.
 */
export function optionSummary(l: Read, ref: number | null): string {
  const at = ref != null && ref > 0 ? ref : l.spot;
  const out: string[] = [];
  const by = expiryDay(l.major);
  if (l.move > 0 && at > 0) out.push("Options price a ±" + ((l.move / at) * 100).toFixed(1) + "% move" + (by ? " by " + by : "") + ".");
  if (l.flip != null && at > 0) out.push(at >= l.flip
    ? "Price is above the gamma flip at " + level(l.flip, at) + ": dealers' hedging leans against moves."
    : "Price is below the gamma flip at " + level(l.flip, at) + ": dealers' hedging adds to moves.");
  const walls: string[] = [];
  if (l.callWall != null) walls.push("calls at " + level(l.callWall, at));
  if (l.putWall != null) walls.push("puts at " + level(l.putWall, at));
  if (walls.length) out.push("Most open interest: " + walls.join(", ") + ".");
  return out.join(" ") || "The option chain has too little open interest to read.";
}

/** Where the figures come from and how fresh they are, in a few words. */
export function optionSource(s: { venue: string; session: "open" | "closed" | "24/7"; delayed: boolean; stale: boolean; proxy: boolean; ticker: string }): string {
  const base = s.venue === "Deribit" ? "Deribit" : s.session === "open" ? s.venue + ", 15 min delayed" : s.venue + ", last session";
  return (s.proxy ? s.ticker + " on " : "") + base + (s.stale && s.venue === "Deribit" ? ", last known" : "");
}
