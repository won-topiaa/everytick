/**
 * The chain on the front page, as numbers. Solana makes a block every slot, four in a row by each leader; the page
 * draws them as they come: a leader's blocks stack in a column, each drops into place and fills with what it carried,
 * and the columns slide left as the next leader starts. The clock is the chain's (slot number, slot length and transactions per block come from
 * /api/worker/front); between two readings it runs on by itself and is pulled back gently, never backwards.
 * Pure: features/landing/Chain.tsx draws what this returns.
 */
export interface Clock { slot: number; at: number; slotMs: number }

/** The slot at a moment, with its fraction: 1234.5 is halfway through slot 1234. */
export const slotAt = (c: Clock, now: number) => c.slot + (now - c.at) / c.slotMs;

/**
 * A new reading of the chain's clock. The page's clock keeps running; it is moved toward the reading over the next
 * few seconds (never backwards: a block that has arrived stays), and set outright when it is far off.
 */
export function resync(cur: Clock | null, read: Clock, now: number): Clock {
  if (!cur) return read;
  const mine = slotAt(cur, now), theirs = slotAt(read, now), off = theirs - mine;
  if (Math.abs(off) > 40) return read;
  // run a little faster or slower for the next 4 s so the two agree then; never slower than half speed
  const span = 4000, rate = Math.max(0.5, (span / read.slotMs + off) / (span / read.slotMs));
  return { slot: mine, at: now, slotMs: read.slotMs / rate };
}

/** A block's drop into place: a short fall with a soft settle (a damped spring), 0 → 1 over `ms`. */
export function drop(ms: number, dur = 520): number {
  const t = Math.min(1, Math.max(0, ms / dur));
  if (t >= 1) return 1;
  return 1 - Math.exp(-9 * t) * Math.cos(6 * t);   // about 2% past its place, then still
}
/** Ease for figures that settle (fill level, fade): fast start, gentle end. */
export const settle = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

/** Solana gives each leader four slots in a row; the page stacks a leader's four blocks in one column. */
export const PER_LEADER = 4;

export interface Look { size: number; gap: number; radius: number; pitch: number; head: number; base: number; grid: number; pad: number; dots: number }
/**
 * Sizes for a band `w` wide and `h` high: blocks a little smaller on a phone, the newest column where a reader's eye
 * ends a line, the stacks standing on a floor above the band's foot (the figures sit under it: one line on a phone, two on a desk).
 */
export function look(w: number, h: number): Look {
  const phone = w < 720, size = phone ? 16 : 24, gap = phone ? 4 : 6;
  return { size, gap, radius: phone ? 4 : 6, pitch: size + (phone ? 6 : 10), head: Math.round(w * (phone ? 0.84 : 0.8)), base: h - (phone ? 24 : 42), grid: phone ? 4 : 5, pad: phone ? 3 : 3.5, dots: phone ? 4 : 6 };
}

/** A block's transactions, varied around the chain's average the same way every time it is drawn. */
export const txOf = (slot: number, txPerSlot: number) => txPerSlot * (0.55 + hash(slot, 7) * 0.9);
/** How many of a block's cells its transactions fill: a busy block fills all of them, a quiet one a few rows. */
export function cellsFor(slot: number, txPerSlot: number, grid: number): number {
  if (!(txPerSlot > 0)) return 0;
  const share = Math.min(1, Math.max(0.16, txOf(slot, txPerSlot) / (txPerSlot * 1.45)));
  return Math.round(grid * grid * share);
}

/** One transaction mark stands for this many transactions; a block shows between 3 and `max` of them. */
export const marksFor = (txPerSlot: number, max: number) => Math.max(3, Math.min(max, Math.round(txPerSlot / 50)));

/** A number in [0, 1) from integers: where a block's marks fall and when, the same every time it is drawn. */
export function hash(a: number, b: number): number { const x = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453; return x - Math.floor(x); }

export interface Drawn {
  slot: number; x: number; y: number; alpha: number; newest: boolean;
  /** cells its transactions fill once it has landed, and how many are lit now (fractional: the next one is fading in) */
  cells: number; lit: number;
  /** transactions still falling into it */
  marks: { x: number; y: number; alpha: number }[];
}
/**
 * What is on screen at a moment. A leader's four blocks stack in a column, bottom up, each dropping onto the one below
 * and filling row by row with what it carried; when the next leader starts, the columns slide one place left (a short
 * ease, not a constant drift) and the new column fills at the head. Older columns dim as they go.
 */
export function scene(c: Clock, now: number, w: number, L: Look, txPerSlot: number): Drawn[] {
  const f = slotAt(c, now), top = Math.floor(f), W = Math.floor(top / PER_LEADER), out: Drawn[] = [];
  const slide = settle(((f - W * PER_LEADER) * c.slotMs) / 420), marks = marksFor(txPerSlot, L.dots);
  for (let win = W; ; win--) {
    const off = W - win - 1 + slide, x = L.head - off * L.pitch;
    if (x + L.size < -L.pitch) break;
    const fade = Math.min(1, Math.max(0, (x + L.size) / (L.pitch * 3))) * Math.max(0.1, 1 - Math.max(0, off) / 22);
    for (let j = 0; j < PER_LEADER; j++) {
      const k = win * PER_LEADER + j;
      if (k > top) break;
      const age = (f - k) * c.slotMs, d = drop(age);
      const y = L.base - (j + 1) * L.size - j * L.gap - (1 - d) * L.size * 1.4;
      const cells = cellsFor(k, txPerSlot, L.grid), lit = cells * settle((age - 60) / 650);
      const ms: Drawn["marks"] = [];
      if (age < 1100) for (let i = 0; i < marks; i++) {
        const start = 60 + hash(k, i) * 420, t = (age - start) / 360;
        if (t <= 0) continue;
        const into = y + L.pad + hash(k, i + 57) * (L.size - 2 * L.pad);
        ms.push({ x: x + L.pad + hash(k, i + 31) * (L.size - 2 * L.pad), y: into - (1 - settle(t)) * L.size * 1.8, alpha: Math.min(1, t * 2) * Math.max(0, 1 - Math.max(0, t - 1) * 2) });
      }
      out.push({ slot: k, x, y, alpha: Math.min(1, age / 200) * fade, newest: k === top, cells, lit, marks: ms });
    }
  }
  return out;
}

/** Where a block's cell `i` sits: rows fill from the floor up, left to right, like a glass filling. */
export function cellAt(i: number, L: Look): { x: number; y: number; s: number } {
  const s = (L.size - 2 * L.pad - (L.grid - 1)) / L.grid, row = L.grid - 1 - Math.floor(i / L.grid), col = i % L.grid;
  return { x: L.pad + col * (s + 1), y: L.pad + row * (s + 1), s };
}
