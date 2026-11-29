/**
 * Exit ideas for the ticket (owner, 29 Nov 2026: "when I go long or short, suggest a take-profit and a stop-loss, or
 * work out the reward to risk"). Pure: the chart's candles in, prices out; nothing here sends an order.
 *
 * - Stops: just past the recent swing (the lowest low of the last 20 closed bars for a long, the highest high for a
 *   short, a quarter of an ATR beyond it so a wick to the level does not take it), and 1.5 ATR from the entry.
 * - Targets: 1.5, 2 and 3 times the stop's distance (R), and the recent swing on the other side (the highest high of
 *   the last 50 closed bars for a long), with its R.
 * - Reward to risk of the prices in the ticket: the dollars risked and to be won, the risk as a share of the funds,
 *   and the share of trades that must win to break even (1 / (1 + R)). Fees are not counted.
 * A stop past the liquidation price is flagged: the position would be liquidated before it is reached.
 */
export type Side = "long" | "short";
export interface Bar { time: number; open: number; high: number; low: number; close: number }
export interface Idea {
  label: string;
  /** what the idea is measured from: the recent swing, the average range (ATR), or a multiple of the stop's distance */
  kind: "swing" | "atr" | "multiple";
  price: number;
  /** signed fraction from the entry: −0.016 is 1.6% below */
  move: number;
  /** for a target, its multiple of the stop's distance */
  r?: number;
  /** for a stop, past the liquidation price */
  pastLiq?: boolean;
}

const SWING_BARS = 20, TARGET_BARS = 50, ATR_BARS = 14;

/** Wilder's average true range over the bars, or null with too few. */
export function atr(bars: readonly Bar[], n = ATR_BARS): number | null {
  if (bars.length < n + 1) return null;
  const tr = bars.slice(1).map((b, i) => Math.max(b.high - b.low, Math.abs(b.high - bars[i].close), Math.abs(b.low - bars[i].close)));
  let a = tr.slice(0, n).reduce((s, v) => s + v, 0) / n;
  for (let i = n; i < tr.length; i++) a = (a * (n - 1) + tr[i]) / n;
  return Number.isFinite(a) && a > 0 ? a : null;
}

/** A price on the market's tick. */
export function onTick(price: number, tick?: number): number {
  if (!(tick && tick > 0)) return price;
  const dp = Math.max(0, Math.min(12, Math.ceil(-Math.log10(tick) - 1e-9)));
  return Number((Math.round(price / tick) * tick).toFixed(dp));
}

/** The bars before the newest: the newest is still moving. */
const closed = (bars: readonly Bar[], n: number) => bars.slice(Math.max(0, bars.length - 1 - n), -1);

export function stopIdeas(o: { side: Side; entry: number; bars: readonly Bar[]; liq?: number | null; tick?: number }): Idea[] {
  const { side, entry, bars, liq, tick } = o, dir = side === "long" ? 1 : -1;
  if (!(entry > 0) || bars.length < 3) return [];
  const a = atr(bars), recent = closed(bars, SWING_BARS), ideas: Idea[] = [];
  const add = (label: string, kind: Idea["kind"], raw: number) => {
    const price = onTick(raw, tick);
    if (!(price > 0) || (price - entry) * dir >= 0) return;
    ideas.push({ label, kind, price, move: price / entry - 1, ...(liq && liq > 0 && (price - liq) * dir <= 0 ? { pastLiq: true } : {}) });
  };
  if (recent.length) {
    const swing = side === "long" ? Math.min(...recent.map(b => b.low)) : Math.max(...recent.map(b => b.high));
    if ((swing - entry) * dir < 0) add(side === "long" ? "Swing low" : "Swing high", "swing", swing - dir * (a ? a * .25 : swing * .001));
  }
  if (a) add("1.5 ATR", "atr", entry - dir * a * 1.5);
  return ideas.sort((x, y) => Math.abs(x.move) - Math.abs(y.move));
}

export function targetIdeas(o: { side: Side; entry: number; stop: number; bars: readonly Bar[]; tick?: number }): Idea[] {
  const { side, entry, stop, bars, tick } = o, dir = side === "long" ? 1 : -1, risk = (entry - stop) * dir;
  if (!(entry > 0) || !(risk > 0)) return [];
  const ideas: Idea[] = [1.5, 2, 3].map(r => {
    const price = onTick(entry + dir * r * risk, tick);
    return { label: `${r}R`, kind: "multiple" as const, price, move: price / entry - 1, r };
  }).filter(i => i.price > 0);
  const recent = closed(bars, TARGET_BARS);
  if (recent.length) {
    const swing = side === "long" ? Math.max(...recent.map(b => b.high)) : Math.min(...recent.map(b => b.low));
    const price = onTick(swing, tick), r = (price - entry) * dir / risk;
    if (r >= .5 && price > 0) ideas.push({ label: side === "long" ? "Swing high" : "Swing low", kind: "swing", price, move: price / entry - 1, r: Math.round(r * 10) / 10 });
  }
  return ideas.sort((x, y) => Math.abs(x.move) - Math.abs(y.move));
}

export interface RiskReward {
  /** reward over risk; null without a valid take-profit */
  rr: number | null;
  /** dollars lost at the stop and won at the take-profit, for this size; null without a size */
  risk: number | null; reward: number | null;
  /** the risk as a share of the funds; null without both */
  riskOfFunds: number | null;
  /** the share of trades that must win to break even at this R: 1 / (1 + R) */
  winsNeeded: number | null;
  /** the stop is past the liquidation price */
  pastLiq: boolean;
}

/** Reward to risk of a stop (needed) and a take-profit (optional) on their right sides of the entry; else null. */
export function riskReward(o: { side: Side; entry: number; sl: number; tp?: number; base?: number; funds?: number | null; liq?: number | null }): RiskReward | null {
  const { side, entry, sl, tp, base, funds, liq } = o, dir = side === "long" ? 1 : -1;
  const lossMove = (entry - sl) * dir, gainMove = tp && tp > 0 ? (tp - entry) * dir : 0;
  if (!(entry > 0) || !(sl > 0) || !(lossMove > 0)) return null;
  const rr = gainMove > 0 ? gainMove / lossMove : null;
  const risk = base && base > 0 ? lossMove * base : null, reward = base && base > 0 && gainMove > 0 ? gainMove * base : null;
  return {
    rr, risk, reward,
    riskOfFunds: risk != null && funds && funds > 0 ? risk / funds : null,
    winsNeeded: rr != null ? 1 / (1 + rr) : null,
    pastLiq: !!(liq && liq > 0 && (sl - liq) * dir <= 0),
  };
}
