/**
 * The large trades of a token, and who made them — what "whale moves" means for something with no perp.
 *
 * Works on the trades our own tape holds for the token (features/spot/server/tokentape.ts): each with its USD size, side,
 * wallet and time. "Large" is relative to the token: ten times its typical trade, raised to a round figure and
 * never under $500, so a memecoin trading in $30 clips and a pre-IPO token trading in $2,000 clips each get a
 * list that means something. Nothing here reaches the network.
 */
export interface TradeIn { id: string; time: number; quote: number; side: "buy" | "sell"; wallet: string; price: number; base: number }
export interface LargeTrade { id: string; time: number; usd: number; side: "buy" | "sell"; wallet: string; price: number }
export interface WalletFlow { wallet: string; buyUsd: number; sellUsd: number; netUsd: number; trades: number }
export interface LargeTrades {
  /** trades of this many USD and more are listed */
  threshold: number;
  /** the oldest trade looked at (ms): the list covers from here to now */
  from: number | null;
  /** every trade looked at, large or not */
  seen: number;
  count: number; buyUsd: number; sellUsd: number;
  /** newest first */
  trades: LargeTrade[];
  /** the wallets behind the large trades, by how much they moved one way */
  wallets: WalletFlow[];
}

export const MAX_TRADES = 40, MAX_WALLETS = 5;
const STEPS = [500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000];
const ok = (p: TradeIn) => !!p && typeof p.id === "string" && Number.isFinite(p.quote) && p.quote > 0 && Number.isFinite(p.time) && (p.side === "buy" || p.side === "sell") && typeof p.wallet === "string";

/** Ten times the median trade, up to the next round figure; $500 at the least. */
export function largeThreshold(usd: number[]): number {
  if (!usd.length) return STEPS[0];
  const s = usd.slice().sort((a, b) => a - b), m = s.length >> 1;
  const median = s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  return STEPS.find((v) => v >= median * 10) ?? STEPS[STEPS.length - 1];
}

export function pickLarge(prints: TradeIn[]): LargeTrades {
  const seenIds = new Set<string>();
  const all: TradeIn[] = [];
  for (const p of Array.isArray(prints) ? prints : []) { if (!ok(p) || seenIds.has(p.id)) continue; seenIds.add(p.id); all.push(p); }
  const threshold = largeThreshold(all.map((p) => p.quote));
  const large = all.filter((p) => p.quote >= threshold).sort((a, b) => b.time - a.time);
  const flows = new Map<string, WalletFlow>();
  let buyUsd = 0, sellUsd = 0;
  for (const p of large) {
    if (p.side === "buy") buyUsd += p.quote; else sellUsd += p.quote;
    const f = flows.get(p.wallet) || { wallet: p.wallet, buyUsd: 0, sellUsd: 0, netUsd: 0, trades: 0 };
    if (p.side === "buy") f.buyUsd += p.quote; else f.sellUsd += p.quote;
    f.netUsd = f.buyUsd - f.sellUsd; f.trades += 1;
    flows.set(p.wallet, f);
  }
  return {
    threshold, seen: all.length, count: large.length, buyUsd, sellUsd,
    from: all.length ? all.reduce((m, p) => Math.min(m, p.time), Infinity) : null,
    trades: large.slice(0, MAX_TRADES).map((p) => ({ id: p.id, time: p.time, usd: p.quote, side: p.side, wallet: p.wallet, price: p.price })),
    wallets: [...flows.values()].sort((a, b) => Math.abs(b.netUsd) - Math.abs(a.netUsd) || b.trades - a.trades).slice(0, MAX_WALLETS),
  };
}

/** "3 h", "14 min": how far back the list reaches. */
export function reach(from: number | null, now = Date.now()): string {
  if (from == null) return "";
  const min = Math.max(1, Math.round((now - from) / 60_000));
  return min < 90 ? min + " min" : min < 48 * 60 ? Math.round(min / 60) + " h" : Math.round(min / 1440) + " d";
}
/** One line for the top of the panel. */
export function largeSummary(l: LargeTrades, now = Date.now()): string {
  const size = "$" + (l.threshold >= 1000 ? l.threshold / 1000 + "K" : l.threshold);
  if (!l.seen) return "No trades on record for this token yet.";
  if (!l.count) return `No trade of ${size} or more in the last ${reach(l.from, now)}.`;
  const net = l.buyUsd - l.sellUsd, k = (v: number) => (Math.abs(v) >= 1e6 ? (Math.abs(v) / 1e6).toFixed(1) + "M" : Math.abs(v) >= 1e3 ? Math.round(Math.abs(v) / 1e3) + "K" : String(Math.round(Math.abs(v))));
  const lean = Math.abs(net) < 0.1 * (l.buyUsd + l.sellUsd) ? "evenly split between buys and sells" : (net > 0 ? "$" + k(net) + " more bought than sold" : "$" + k(net) + " more sold than bought");
  return `${l.count} trade${l.count === 1 ? "" : "s"} of ${size} or more in the last ${reach(l.from, now)}, ${lean}.`;
}
