/** Order-book grouping. Steps are multiples of the market tick, and the ladder is padded so every price in the window is shown. */

export const BOOK_ROWS = 18;
/** how many windows of BOOK_ROWS steps from the touch the book looks through for levels that hold size */
export const REACH = 12;
const MULTS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

export function stepOptions(tick: number): number[] {
  const base = tick > 0 && Number.isFinite(tick) ? tick : 0.01;
  return MULTS.map((m) => Number((base * m).toPrecision(12)));
}

export function formatStep(step: number): string {
  if (!(step > 0) || !Number.isFinite(step)) return "0";
  const dp = decimals(step);
  return step.toFixed(dp);
}

/**
 * Finest tick multiple that still shows about 15 populated levels. The book lists only levels that hold size, out
 * to twelve windows from the touch (Book.tsx), so that is the reach counted here; counting only the first window
 * pushed a book that is dense at the touch and sparse further out (Phoenix's SOL: cents near the mark, dollars
 * below) to whole-dollar rows that hid the touch. Coarser steps are offered in the menu.
 */
export function defaultStep(tick: number, bids: [number, number][], asks: [number, number][], rows = BOOK_ROWS): number {
  const options = stepOptions(tick);
  let best = options[0];
  let bestN = -1;
  for (const step of options) {
    const n = Math.max(populated(bids, step, "bid", rows * REACH), populated(asks, step, "ask", rows * REACH));
    if (n > bestN) { best = step; bestN = n; }
    if (n >= 15) return step;
  }
  return best;
}

export function depthPct(size: number, max: number): number {
  if (!(max > 0) || !(size > 0)) return 0;
  return Math.min(100, (size / max) * 100);
}

/** [price, size, cumulative]. Cumulative walks outward from the spread. Empty prices stay in the ladder at size 0. */
export function ladder(
  levels: [number, number][],
  step: number,
  count: number,
  side: "bid" | "ask",
  anchor?: number | null,
): [number, number, number][] {
  if (!(step > 0) || count <= 0) return [];
  const dir = side === "ask" ? 1 : -1;
  const buckets = new Map<number, number>();
  for (const [price, size] of levels) {
    if (!(price > 0) || !(size > 0)) continue;
    const key = tickIndex(price, step, side);
    buckets.set(key, (buckets.get(key) || 0) + size);
  }
  let origin: number | null = null;
  if (buckets.size) {
    const indexes = [...buckets.keys()].sort((a, b) => dir * (a - b));
    origin = indexes[0];
  } else if (anchor != null && anchor > 0) {
    origin = tickIndex(anchor, step, side);
  }
  if (origin == null) return [];
  const digits = decimals(step);
  const rows: [number, number, number][] = [];
  let run = 0;
  for (let i = 0; i < count; i++) {
    const index = origin + dir * i;
    const price = Number((index * step).toFixed(digits));
    if (!(price > 0)) break;
    const size = buckets.get(index) || 0;
    run += size;
    rows.push([price, size, run]);
  }
  return rows;
}

function populated(levels: [number, number][], step: number, side: "bid" | "ask", rows: number): number {
  const buckets = new Set<number>();
  let touch = side === "bid" ? -Infinity : Infinity;
  for (const [price, size] of levels) {
    if (!(price > 0 && size > 0)) continue;
    const bucket = tickIndex(price, step, side);
    buckets.add(bucket);
    touch = side === "bid" ? Math.max(touch, bucket) : Math.min(touch, bucket);
  }
  let filled = 0;
  for (const bucket of buckets) if (bucket > 0 && Math.abs(touch - bucket) < rows) filled++;
  return filled;
}

/** Walk the original orders through a displayed price bucket, preserving the price of each resting lot. */
export function depthThrough(levels: [number, number][], side: "bid" | "ask", step: number, through: number) {
  const boundary = tickIndex(through, step, side);
  let quantity = 0, notional = 0;
  for (const [price, size] of levels) {
    if (!(price > 0 && size > 0)) continue;
    const index = tickIndex(price, step, side);
    if (side === "bid" ? index < boundary : index > boundary) continue;
    quantity += size;
    notional += price * size;
  }
  return { quantity, notional, average: quantity > 0 ? notional / quantity : null };
}

function tickIndex(price: number, step: number, side: "bid" | "ask"): number {
  const n = price / step;
  return side === "bid" ? Math.floor(n + 1e-8) : Math.ceil(n - 1e-8);
}

export function stepDecimals(step: number): number {
  if (!(step > 0) || !Number.isFinite(step)) return 0;
  return decimals(step);
}

function decimals(step: number): number {
  const [mantissa, exponent] = step.toExponential().split("e");
  return Math.min(10, Math.max(0, (mantissa.split(".")[1]?.length || 0) - Number(exponent)));
}



export interface PoolCurve {
  longAvailableUsd: number;
  shortAvailableUsd: number;
  impactScaleBps: number;
  minOffsetBps: number;
}

/** [price, totalSize, totalCum, clobSize, poolSize, clobCum] */
export type UnifiedRow = [number, number, number, number, number, number];

/**
 * Overlay routed pool liquidity curves (Jupiter Perps, GMX-Solana, 1-TX Spot Prop-AMM/Lending)
 * directly onto live CLOB price buckets at 0ms latency.
 *
 * Uses cumulative curve deltas between displayed price levels so total executable USD through
 * any price P is conserved regardless of the selected tick grouping step, while keeping the
 * tightest top-of-book spread (<= minOffsetBps) purely CLOB.
 */
export function overlayPoolLiquidity(
  clobRows: [number, number, number][],
  side: "bid" | "ask",
  mid: number | null | undefined,
  curves: PoolCurve[] | null | undefined,
): UnifiedRow[] {
  if (!clobRows.length) return [];
  if (!curves?.length || !(mid != null && mid > 0)) {
    return clobRows.map(([p, s, c]) => [p, s, c, s, 0, c]);
  }
  const active = curves.filter((c) => (side === "ask" ? c.longAvailableUsd : c.shortAvailableUsd) > 0);
  if (!active.length) {
    return clobRows.map(([p, s, c]) => [p, s, c, s, 0, c]);
  }
  const prevCurveUsd = new Array<number>(active.length).fill(0);
  let totalCum = 0;
  let clobCum = 0;
  const out: UnifiedRow[] = [];
  for (const [price, clobSize] of clobRows) {
    const distBps = Math.max(0, ((side === "ask" ? price - mid : mid - price) / mid) * 10_000);
    let poolUsdDelta = 0;
    for (let i = 0; i < active.length; i++) {
      const c = active[i];
      const cap = side === "ask" ? c.longAvailableUsd : c.shortAvailableUsd;
      const effBps = Math.max(0, distBps - c.minOffsetBps);
      const scale = Math.max(10, c.impactScaleBps);
      const cumUsd = effBps > 0 ? cap * Math.min(1, Math.sqrt(effBps / scale)) : 0;
      const delta = Math.max(0, cumUsd - prevCurveUsd[i]);
      if (cumUsd > prevCurveUsd[i]) prevCurveUsd[i] = cumUsd;
      poolUsdDelta += delta;
    }
    const poolSize = price > 0 ? poolUsdDelta / price : 0;
    const totalSize = clobSize + poolSize;
    totalCum += totalSize;
    clobCum += clobSize;
    out.push([price, totalSize, totalCum, clobSize, poolSize, clobCum]);
  }
  return out;
}

/** Sweep summary across displayed unified rows through `through` price (preserves CLOB vs Pool mix). */
export function unifiedDepthThrough(rows: UnifiedRow[], side: "bid" | "ask", through: number) {
  let quantity = 0, notional = 0, clobQuantity = 0, poolQuantity = 0;
  for (const [price, totalSize, , clobSize, poolSize] of rows) {
    if (side === "bid" ? price < through - 1e-12 : price > through + 1e-12) continue;
    quantity += totalSize;
    notional += price * totalSize;
    clobQuantity += clobSize;
    poolQuantity += poolSize;
  }
  return {
    quantity,
    notional,
    average: quantity > 0 ? notional / quantity : null,
    clobQuantity,
    poolQuantity,
  };
}
