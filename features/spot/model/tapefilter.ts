/**
 * Keeps mis-priced prints out of a token's tape.
 *
 * A routed swap that only passes through a token (or through a pool authority shared by many pools) can net to
 * a tiny amount of the token against a large quote leg, which prices at many times the market: one such print
 * draws a wick that flattens the whole chart. A real move is followed by more trades at the new level, so a
 * print far from the recent median is held back until the next print agrees with it; if the next print is back
 * at the old level the held one is dropped.
 */
export interface Px { time: number; price: number; quote: number }

const FAR = 2.5;        // further than this from the recent median needs a second print to agree
const AGREE = 1.6;      // "agrees" = within this factor of the held print
const SMALL = 25;       // dollars: dust prints are held to a tighter band, they are mostly mis-priced hops
const SMALL_FAR = 1.35;
const STALE_MS = 15 * 60_000;   // a reference older than this says nothing about the price now

export class OutlierGuard<T extends Px> {
  private recent: { time: number; price: number }[] = [];
  private held: T | null = null;

  /** Feed prints in time order; returns the ones to admit (possibly a held one first). */
  push(p: T): T[] {
    if (!(p.price > 0)) return [];
    const ref = this.reference(p.time);
    if (ref == null) { this.held = null; return this.admit([p]); }
    const r = p.price / ref;
    if (p.quote < SMALL && (r > SMALL_FAR || r < 1 / SMALL_FAR)) return [];
    if (r <= FAR && r >= 1 / FAR) { this.held = null; return this.admit([p]); }
    const h = this.held;
    if (h && p.price <= h.price * AGREE && p.price >= h.price / AGREE) {
      // the market really moved: start measuring from the new level
      this.held = null; this.recent = [];
      return this.admit([h, p]);
    }
    this.held = p;
    return [];
  }
  private reference(now: number): number | null {
    const r = this.recent;
    if (r.length < 5 || now - r[r.length - 1].time > STALE_MS) return null;
    const s = r.map((x) => x.price).sort((a, b) => a - b);
    return s[s.length >> 1];
  }
  private admit(list: T[]): T[] {
    for (const p of list) { this.recent.push({ time: p.time, price: p.price }); if (this.recent.length > 7) this.recent.shift(); }
    return list;
  }
  /** Continue from prints that were already admitted (after a merge). */
  seed(tail: Px[]) { this.recent = tail.slice(-7).map((p) => ({ time: p.time, price: p.price })); this.held = null; }
}

/** A whole history at once (already in time order). */
export function sane<T extends Px>(prints: T[]): T[] {
  const g = new OutlierGuard<T>();
  const out: T[] = [];
  for (const p of prints) out.push(...g.push(p));
  return out;
}
