/**
 * Keeps mis-priced prints out of a token's tape.
 *
 * A routed swap that only passes through a token (or through a pool authority shared by many pools) can net to
 * a tiny amount of the token against a large quote leg, which prices at many times the market: one such print
 * draws a wick that flattens the whole chart. A real move is followed by more trades at the new level, so a
 * print far from the recent median is held back until the next print agrees with it; if the next print is back
 * at the old level the held one is dropped.
 */
export interface Px { time: number; price: number; quote: number; wallet?: string | null }

// How far a print may sit from the recent median depends on how tightly recent prints agree: a wrapped/pegged
// asset (cbBTC trades within a few bps print to print) can't jump 15% on one trade, a fresh memecoin can.
const K = 10;                   // band = K x the median absolute log-deviation of recent prints...
const MIN = Math.log(1.04);     // ...but never tighter than 4%
const MAX = Math.log(2.5);      // ...nor wider than 2.5x
const AGREE_MIN = Math.log(1.1), AGREE_MAX = Math.log(1.6);  // "agrees" with a held print
const WINDOW = 15;
const STALE_MS = 15 * 60_000;   // a reference older than this says nothing about the price now

export class OutlierGuard<T extends Px> {
  private recent: { time: number; price: number }[] = [];
  private held: T | null = null;
  private moved = false;   // the window restarted at a confirmed move, rather than at a launch or after silence

  /** Feed prints in time order; returns the ones to admit (possibly a held one first). */
  push(p: T): T[] {
    if (!(p.price > 0)) return [];
    const ref = this.reference(p.time);
    if (ref == null) { this.held = null; return this.admit([p]); }
    const d = Math.abs(Math.log(p.price / ref.mid));
    if (d <= ref.band) { this.held = null; return this.admit([p]); }
    const h = this.held;
    const agree = Math.min(AGREE_MAX, Math.max(AGREE_MIN, 2 * ref.band));
    // an arbitrage bot's own sell+buy pair across a mis-priced pool must not vouch for itself
    if (h && !(h.wallet && h.wallet === p.wallet) && Math.abs(Math.log(p.price / h.price)) <= agree) {
      // the market really moved: start measuring from the new level, which the two agreeing prints already set
      this.held = null; this.recent = []; this.moved = true;
      return this.admit([h, p]);
    }
    this.held = p;
    return [];
  }
  private reference(now: number): { mid: number; band: number } | null {
    const r = this.recent;
    if (r.length === 0 || now - r[r.length - 1].time > STALE_MS) { this.moved = false; return null; }
    const mid = median(r.map((x) => x.price));
    // too few prints to measure dispersion: right after a move, still keep out what is wildly off the new level
    if (r.length < 5) return this.moved ? { mid, band: MAX } : null;
    const mad = median(r.map((x) => Math.abs(Math.log(x.price / mid))));
    return { mid, band: Math.min(MAX, Math.max(MIN, K * mad)) };
  }
  private admit(list: T[]): T[] {
    for (const p of list) { this.recent.push({ time: p.time, price: p.price }); if (this.recent.length > WINDOW) this.recent.shift(); }
    return list;
  }
  /** Continue from prints that were already admitted (after a merge). */
  seed(tail: Px[]) { this.recent = tail.slice(-WINDOW).map((p) => ({ time: p.time, price: p.price })); this.held = null; this.moved = false; }
}

function median(xs: number[]): number {
  const s = xs.slice().sort((a, b) => a - b);
  return s[s.length >> 1];
}

/** A whole history at once (already in time order). */
export function sane<T extends Px>(prints: T[]): T[] {
  const g = new OutlierGuard<T>();
  const out: T[] = [];
  for (const p of prints) out.push(...g.push(p));
  return out;
}
