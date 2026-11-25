/**
 * What wakes a wallet's agent while the trader is away: a fill (a position opened, grew, shrank or closed), a
 * position nearing its liquidation price, and Hylo's dollar off its peg while the wallet holds Hylo. Pure: the
 * last snapshot and this one in, the events and the snapshot to keep out. Thresholds have a gap between warning and
 * re-arming, so a price wobbling around a line says it once, not every check.
 */
export interface PosLite { symbol: string; side: "long" | "short"; size: number; mark: number | null; liq: number | null }
export interface Snapshot { at: number; positions: Record<string, { size: number; side: "long" | "short" }>; armed: Record<string, "ok" | "near" | "close">; peg: "ok" | "off" }
export interface WakeEvent { kind: "fill" | "liq" | "peg"; key: string; urgent: boolean; title: string; body: string; symbol?: string }

export const LIQ_NEAR = 0.10, LIQ_CLOSE = 0.05, LIQ_REARM = 0.13;
export const PEG_OFF = 0.995, PEG_BACK = 0.998;

const qty = (n: number) => +Math.abs(n).toPrecision(6);
const pct = (f: number) => (f * 100).toFixed(1) + "%";

export function liqDistance(p: PosLite): number | null {
  if (p.mark == null || p.liq == null || !(p.mark > 0)) return null;
  return Math.abs(p.mark - p.liq) / p.mark;
}

export function wake(prev: Snapshot | null, positions: PosLite[], hylo: { held: boolean; hyUsd: number | null }, now: number): { events: WakeEvent[]; next: Snapshot } {
  const events: WakeEvent[] = [];
  const nowPos: Snapshot["positions"] = {};
  // a cross and an isolated position on the same side of a market are one exposure here: their sizes add
  for (const p of positions) { const k = p.symbol + ":" + p.side; nowPos[k] = { size: (nowPos[k]?.size || 0) + Math.abs(p.size), side: p.side }; }
  // fills: only against a snapshot this wallet already had (the first look is the baseline, not news)
  if (prev) {
    const keys = new Set([...Object.keys(prev.positions), ...Object.keys(nowPos)]);
    for (const k of keys) {
      const a = prev.positions[k]?.size || 0, b = nowPos[k]?.size || 0;
      if (Math.abs(a - b) <= Math.max(a, b) * 1e-6) continue;
      const [symbol, side] = k.split(":");
      const what = a === 0 ? "opened" : b === 0 ? "closed" : b > a ? "grew" : "shrank";
      // keyed by the moment: the same size reached again later (closed twice, a day apart) is news again
      events.push({ kind: "fill", key: "fill:" + k + ":" + a + ">" + b + ":" + now, urgent: false, symbol, title: symbol + " " + side + " " + what,
        body: what === "opened" ? "A " + side + " of " + qty(b) + " " + symbol + " is open." : what === "closed" ? "The " + symbol + " " + side + " is closed." : "The " + symbol + " " + side + " went from " + qty(a) + " to " + qty(b) + "." });
    }
  }
  // liquidation distance, with a gap before it re-arms
  const armed: Snapshot["armed"] = {};
  for (const p of positions) {
    const k = p.symbol + ":" + p.side, d = liqDistance(p), was = prev?.armed[k] || "ok";
    if (d == null) { armed[k] = was; continue; }
    const level = d <= LIQ_CLOSE ? "close" : d <= LIQ_NEAR ? "near" : d >= LIQ_REARM ? "ok" : was === "ok" ? "ok" : was;
    armed[k] = level;
    if ((level === "near" && was === "ok") || (level === "close" && was !== "close")) {
      events.push({ kind: "liq", key: "liq:" + k + ":" + level + ":" + Math.floor(now / 3600_000), urgent: level === "close", symbol: p.symbol,
        title: p.symbol + " " + p.side + " is " + pct(d) + " from liquidation",
        body: "Mark " + p.mark + ", liquidation about " + p.liq + ". Adding margin or closing part of it moves the line away." });
    }
  }
  // Hylo's dollar, only for a wallet holding Hylo
  let peg: Snapshot["peg"] = prev?.peg || "ok";
  if (hylo.held && hylo.hyUsd != null) {
    if (peg === "ok" && hylo.hyUsd < PEG_OFF) {
      peg = "off";
      events.push({ kind: "peg", key: "peg:" + Math.floor(now / 3600_000), urgent: hylo.hyUsd < 0.98, title: "hyUSD is at $" + hylo.hyUsd.toFixed(4),
        body: "Hylo's dollar is under its peg, and this wallet holds Hylo. xSOL's leverage and hyUSD's value move with it." });
    } else if (peg === "off" && hylo.hyUsd >= PEG_BACK) peg = "ok";
  }
  return { events, next: { at: now, positions: nowPos, armed, peg } };
}
