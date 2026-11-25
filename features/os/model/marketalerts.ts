/**
 * What is worth a capsule at the top of the screen besides followed wallets (tested): a whale moving at least
 * $1M on a perp, and a market-moving release half an hour before it lands and the moment it is out. Each carries one
 * line on why it matters. Shown by features/os/TrackedAlerts.tsx; the release chip on charts and tickets uses `soonest`.
 */
export interface WhaleEvent { id: string; time: number; kind: "open" | "close" | "add" | "reduce" | "flip"; short: string; symbol: string; side: "long" | "short"; notional: number; delta: number; price: number }
export interface RelIndicator { id: string; name: string; tier: number; next: number | null; unit: string | null; digits: number; past: { time: number; value: number | null; previous: number | null; moves?: Record<string, Record<string, number>> }[] }
export interface MarketAlert { id: string; text: string; why: string; symbol: string | null; side: "up" | "down" | null }

export const WHALE_MIN_USD = 1_000_000;
const usdShort = (n: number) => "$" + (n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M" : Math.round(n / 1e3) + "K");
const px = (n: number) => (n >= 100 ? n.toLocaleString("en-US", { maximumFractionDigits: 0 }) : n >= 1 ? n.toFixed(2) : n.toPrecision(4));

/** New whale moves worth saying: opening, adding to or flipping a position, by at least WHALE_MIN_USD. */
export function whaleAlerts(events: WhaleEvent[], told: Set<string>, sinceSec: number): MarketAlert[] {
  const out: MarketAlert[] = [];
  for (const e of events) {
    if (told.has(e.id) || e.time < sinceSec) continue;
    // `delta` is already dollars: the change in the position's value (features/perps/server/whales.ts). It was
    // multiplied by the price here, so a $15.7K add on BTC at 62,421 was announced as "$978M" (owner's screen, 19 Nov).
    const moved = Math.abs(e.delta);
    if (!["open", "add", "flip"].includes(e.kind) || moved < WHALE_MIN_USD) continue;
    told.add(e.id);
    const verb = e.kind === "open" ? "opened" : e.kind === "flip" ? "flipped to" : "added to";
    out.push({
      id: "w:" + e.id, symbol: e.symbol, side: e.side === "long" ? "up" : "down",
      text: `Whale ${verb} ${usdShort(moved)} ${e.side} ${e.symbol} at ${px(e.price)}`,
      why: `Now ${usdShort(e.notional)} ${e.side}. Large positions move funding and sit where liquidations cluster.`,
    });
  }
  return out;
}

/** The average absolute move of an asset in the window after this release, over its past releases (percent). */
export function avgMove(ind: RelIndicator, asset = "BTC", win = "60"): { pct: number; n: number } | null {
  const xs = ind.past.map((p) => p.moves?.[asset]?.[win]).filter((x): x is number => typeof x === "number" && isFinite(x));
  if (xs.length < 3) return null;
  return { pct: xs.reduce((a, b) => a + Math.abs(b), 0) / xs.length, n: xs.length };
}
const whyOf = (ind: RelIndicator) => { const m = avgMove(ind); return m ? `BTC moved ${m.pct.toFixed(1)}% on average in the hour after (last ${m.n}).` : "It moves markets every time."; };

/** The next market-moving release within `withinMs`, for the chip on charts and tickets. */
export function soonest(inds: RelIndicator[], nowMs: number, withinMs = 60 * 60_000): { ind: RelIndicator; inMs: number; why: string } | null {
  let best: { ind: RelIndicator; inMs: number; why: string } | null = null;
  for (const ind of inds) {
    if (ind.tier !== 1 || !ind.next) continue;
    const inMs = ind.next * 1000 - nowMs;
    if (inMs <= 0 || inMs > withinMs) continue;
    if (!best || inMs < best.inMs) best = { ind, inMs, why: whyOf(ind) };
  }
  return best;
}

/** Half an hour before a market-moving release, and once its figure is in. */
export function releaseAlerts(inds: RelIndicator[], nowMs: number, told: Set<string>): MarketAlert[] {
  const out: MarketAlert[] = [];
  for (const ind of inds) {
    if (ind.tier !== 1) continue;
    if (ind.next) {
      const inMs = ind.next * 1000 - nowMs, key = "r:" + ind.id + ":" + ind.next + ":soon";
      if (inMs > 0 && inMs <= 30 * 60_000 && !told.has(key)) { told.add(key); out.push({ id: key, symbol: null, side: null, text: `${ind.name} in ${Math.max(1, Math.round(inMs / 60_000))} min`, why: whyOf(ind) }); }
    }
    const last = ind.past[0];
    if (last && last.value != null && nowMs - last.time * 1000 < 20 * 60_000) {
      const key = "r:" + ind.id + ":" + last.time + ":out";
      if (!told.has(key)) {
        told.add(key);
        const f = (v: number | null) => (v == null ? "—" : v.toFixed(ind.digits) + (ind.unit?.startsWith("%") ? "%" : ""));
        const up = last.previous != null ? last.value > last.previous : null;
        out.push({ id: key, symbol: null, side: up == null ? null : up ? "up" : "down", text: `${ind.name} is out: ${f(last.value)} (before ${f(last.previous)})`, why: whyOf(ind) });
      }
    }
  }
  return out;
}

/**
 * Pools pulled (how rugs look), said only for tokens that are the trader's: on one of their boards, picked by them
 * lately, or in their wallet. Said for every token on Solana it was noise that covered the board: two launches no one
 * had looked at (GBPA, BUTTHOLE) sat over the order ticket within minutes of opening it (owner, 16 Nov 2026). A
 * pull in a token you hold is the alert that matters most, so holdings count as soon as the wallet is known.
 */
export interface PullEvent { seq: number; at: number; mint: string; kind: string; share: number | null; usd: number | null }
export function pullsFor<E extends PullEvent>(events: E[], mine: ReadonlySet<string>, told: Set<string>, sinceMs: number, rugLike: (e: E) => boolean): E[] {
  const out = events.filter((e) => mine.has(e.mint) && e.at >= sinceMs && !told.has("l:" + e.seq) && rugLike(e));
  out.forEach((e) => told.add("l:" + e.seq));
  return out;
}
