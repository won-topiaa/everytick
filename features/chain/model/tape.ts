/**
 * The block tape under an order ticket, as numbers: Solana's blocks arriving at the head, every trade of this market
 * dropping into the block it landed in (green bought, red sold), and your own order among them — waiting beside the
 * head while it is on its way, then dropping into its block, ringed, with the slot and the time it took.
 *
 * The clock is the chain's (slot, slot length) read from /api/worker/front, run on between readings; a trade that
 * carries its slot (a token's tape reads it from the chain) goes in that block, one that only carries a time (a
 * perp exchange's print) in the block that was being made at that time.
 * Pure: features/chain/BlockTape.tsx draws what this returns.
 */
import { drop, settle } from "../../landing/model/chain.ts";

/** The chain's clock in wall time: slot `slot` was being made at `at` (ms since 1970). */
export interface WallClock { slot: number; at: number; slotMs: number }
export const slotAtTime = (c: WallClock, t: number) => c.slot + (t - c.at) / c.slotMs;

export interface TapeTrade { id: string; side: "buy" | "sell"; usd: number; slot?: number | null; time: number; /** when this page heard of it */ seen: number }
export type MinePhase = "sending" | "landed" | "confirmed" | "failed";
export interface MineTx { sig: string; phase: MinePhase; sentAt: number; slot?: number | null; ms?: number | null; at: number }

export interface TapeLook { size: number; gap: number; pitch: number; radius: number; head: number; base: number; grid: number; pad: number }
export function tapeLook(w: number, h: number): TapeLook {
  const phone = w < 420, size = phone ? 20 : 22, gap = phone ? 5 : 6;
  return { size, gap, pitch: size + gap, radius: 5, head: w - size * 2 - gap - 4, base: h - 2, grid: 4, pad: 2.5 };
}
/** A cell of a block: the first trades sit on its floor, left to right, then the rows above. */
export function tapeCell(i: number, L: TapeLook) {
  const s = (L.size - 2 * L.pad - (L.grid - 1)) / L.grid, row = L.grid - 1 - Math.floor(i / L.grid), col = i % L.grid;
  return { x: L.pad + col * (s + 1), y: L.pad + row * (s + 1), s };
}

/** The block a trade belongs to. */
export const slotOf = (c: WallClock, t: TapeTrade) => (t.slot != null && t.slot > 0 ? t.slot : Math.floor(slotAtTime(c, t.time)));

/** A trade this large (in dollars) is drawn brighter: the ones a trader's eye should catch. */
export const bigOf = (usds: number[]) => {
  const v = usds.filter((x) => x > 0).sort((a, b) => a - b);
  return v.length < 8 ? Infinity : v[Math.floor(v.length * 0.9)];
};

export interface TapeCellDrawn { i: number; side: "buy" | "sell"; big: boolean; alpha: number; dy: number }
export interface TapeBlock { slot: number; x: number; y: number; alpha: number; newest: boolean; cells: TapeCellDrawn[]; more: number; mine: MineTx | null }
/** Empty blocks folded together between two shown ones: `n` of them, drawn as "·· n" centred on `x`. */
export interface TapeGap { after: number; x: number; n: number; alpha: number }
export interface TapeScene { blocks: TapeBlock[]; gaps: TapeGap[]; waiting: MineTx | null; waitX: number; top: number }

/** The newest blocks are always shown, empty or not: the chain is seen moving. */
export const LIVE = 3;
/** The width a fold of empty blocks takes, in block pitches. */
export const GAP_PITCHES = 1.4;

/**
 * What is on screen at `now`. The newest LIVE blocks, then only the blocks that held this market's trades (or your
 * order), newest first, with each run of empty blocks between them folded into one gap that says how many. A market
 * that trades a few times a minute still fills the tape with its own blocks; a busy one shows block after block.
 * Positions are where each thing stands now; the tape eases what moves (features/chain/BlockTape.tsx).
 * Each block holds its trades (at most grid² cells; `more` counts the rest), a trade first heard of in the last half
 * second falling into its cell; your order waits beside the head while it is on its way, and is ringed in its block.
 */
export function tapeScene(c: WallClock, now: number, w: number, L: TapeLook, trades: TapeTrade[], mine: MineTx[]): TapeScene {
  const f = slotAtTime(c, now), top = Math.floor(f), cap = L.grid * L.grid, blocks: TapeBlock[] = [], gaps: TapeGap[] = [];
  const by = new Map<number, TapeTrade[]>();
  for (const t of trades) { const k = slotOf(c, t); if (k > top || k < top - 3000) continue; const a = by.get(k); if (a) a.push(t); else by.set(k, [t]); }
  const big = bigOf(trades.map((t) => t.usd));
  const mineBy = new Map<number, MineTx>();
  for (const m of mine) if (m.slot != null && m.slot <= top && m.phase !== "sending" && m.phase !== "failed") mineBy.set(m.slot, m);
  const shown = new Set<number>(); for (let k = top; k > top - LIVE; k--) shown.add(k);
  for (const k of by.keys()) shown.add(k); for (const k of mineBy.keys()) shown.add(k);
  const order = [...shown].sort((a, b) => b - a);
  const fadeAt = (x: number) => Math.min(1, Math.max(0, (x + L.size) / (L.pitch * 4)));
  let x = L.head, prev: number | null = null;
  for (const k of order) {
    if (prev != null && prev - k > 1) {
      const gw = GAP_PITCHES * L.pitch;
      gaps.push({ after: k, x: x + L.size - gw / 2, n: prev - k - 1, alpha: fadeAt(x - gw) });
      x -= gw;
    }
    if (x + L.size < -L.pitch) break;
    const age = (f - k) * c.slotMs, y = L.base - L.size - (1 - drop(age)) * L.size;
    const list = (by.get(k) || []).slice().sort((a, b) => a.seen - b.seen);
    const cells: TapeCellDrawn[] = list.slice(0, cap).map((t, i) => {
      const since = now - t.seen;
      return { i, side: t.side, big: t.usd >= big, alpha: settle(since / 260), dy: since < 0 ? -L.size : (drop(since, 420) - 1) * L.size * 1.2 + 0 };
    });
    blocks.push({ slot: k, x, y, alpha: Math.min(1, age / 180) * fadeAt(x), newest: k === top, cells, more: Math.max(0, list.length - cap), mine: mineBy.get(k) || null });
    prev = k; x -= L.pitch;
  }
  const waiting = mine.filter((m) => m.phase === "sending" && now - m.sentAt < 40_000).sort((a, b) => b.sentAt - a.sentAt)[0] || null;
  return { blocks, gaps: gaps.filter((g) => g.x > -L.pitch), waiting, waitX: L.head + L.pitch, top };
}

/** The line under the tape: your order's story while it is fresh, the market's otherwise. */
export function tapeWords(mine: MineTx[], trades: TapeTrade[], c: WallClock | null, now: number, fmt: (n: number) => string): string {
  const m = mine.slice().sort((a, b) => b.at - a.at)[0];
  if (m && now - m.at < 20_000) {
    if (m.phase === "sending") return "Your order is on its way to the next block…";
    if (m.phase === "failed") return "Your order did not go through.";
    const where = m.slot ? "block " + fmt(m.slot) : "a block";
    const ms = m.ms != null && m.ms > 0 ? ", " + fmt(Math.round(m.ms)) + " ms after you signed" : "";
    return (m.phase === "confirmed" ? "Your order is in " : "Your order landed in ") + where + ms + (m.phase === "confirmed" ? ", confirmed." : ".");
  }
  if (!c) return "";
  // the last minute, counted in blocks
  const top = Math.floor(slotAtTime(c, now)), span = Math.round(60_000 / c.slotMs), recent = trades.filter((t) => { const k = slotOf(c, t); return k > top - span && k <= top; });
  return recent.length ? fmt(recent.length) + (recent.length === 1 ? " trade" : " trades") + " in the last minute" : "No trades in the last minute";
}
