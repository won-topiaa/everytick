import assert from "node:assert/strict";
import test from "node:test";
import { BOOK_ROWS, REACH, defaultStep, depthPct, depthThrough, formatStep, ladder, overlayPoolLiquidity, stepOptions, unifiedDepthThrough, type PoolCurve } from "./book.ts";

test("default grouping is the finest tick multiple that shows a full book", () => {
  const tick = 0.0001;
  const bids: [number, number][] = [];
  for (let i = 0; i < 40; i++) bids.push([0.3426 - i * 0.00026, 10]);
  const step = defaultStep(tick, bids, []);
  assert.ok(stepOptions(tick).includes(step));
  assert.ok(step < 0.01);
  // what the book shows: the levels that hold size, out to REACH windows
  const shown = ladder(bids, step, BOOK_ROWS * REACH, "bid").filter((r) => r[1] > 0).slice(0, BOOK_ROWS);
  assert.equal(shown.length, BOOK_ROWS);
});

test("a one-dollar tick with a wide book does not collapse to two rows", () => {
  const bids: [number, number][] = [];
  for (let i = 0; i < 80; i++) bids.push([75878 - i * 8, 1]);
  const step = defaultStep(1, bids, []);
  assert.ok(stepOptions(1).includes(step));
  assert.ok(step < 100);
  const shown = ladder(bids, step, BOOK_ROWS * REACH, "bid").filter((r) => r[1] > 0).slice(0, BOOK_ROWS);
  assert.ok(shown.length >= 15);
});

test("a book dense at the touch and sparse further out keeps the tick (Phoenix SOL, 17 Nov)", () => {
  const bids: [number, number][] = [[72.22, 116], [72.21, 385], [72.2, 1947], [72.17, 2743], [72.16, 24], [72.14, 1916], [72.1, 5], [72.05, 9], [72, 300], [71.9, 12], [71.5, 40], [71, 900], [70, 1200], [69, 8], [67, 4]];
  for (let i = 0; i < 12; i++) bids.push([71.8 - i * 0.03, 3]);
  bids.sort((a, b) => b[0] - a[0]);
  assert.equal(defaultStep(0.01, bids, []), 0.01);
});

test("cumulative walks out from the spread and keeps empty prices", () => {
  const asks: [number, number][] = [[0.3436, 10], [0.344, 5]];
  const rows = ladder(asks, 0.0002, 4, "ask");
  assert.deepEqual(rows, [
    [0.3436, 10, 10],
    [0.3438, 0, 10],
    [0.344, 5, 15],
    [0.3442, 0, 15],
  ]);
  const bids = ladder([[0.3432, 10], [0.3428, 7]], 0.0002, 4, "bid");
  assert.deepEqual(bids, [
    [0.3432, 10, 10],
    [0.343, 0, 10],
    [0.3428, 7, 17],
    [0.3426, 0, 17],
  ]);
  assert.notEqual(rows[rows.length - 1][2], bids[bids.length - 1][2]);
});

test("sizes inside one step add together", () => {
  const rows = ladder([[0.3432, 1], [0.3431, 2], [0.3422, 4]], 0.001, 3, "bid");
  assert.equal(rows[0][0], 0.343);
  assert.equal(rows[0][1], 3);
  assert.equal(rows[0][2], 3);
  assert.equal(rows[1][0], 0.342);
  assert.equal(rows[1][1], 4);
  assert.equal(rows[1][2], 7);
  assert.equal(rows[2][1], 0);
  assert.equal(rows[2][2], 7);
});

test("depth is proportional to the level size", () => {
  assert.equal(depthPct(10, 40), 25);
  assert.equal(depthPct(40, 40), 100);
  assert.equal(depthPct(0, 40), 0);
  assert.equal(depthPct(10, 0), 0);
});

test("notional and average retain each original price even inside one bucket", () => {
  const levels: [number, number][] = [[101.24, 2], [99.1, 3], [100.1, 1], [101.26, 9]];
  const asks = depthThrough(levels, "ask", 0.25, 101.25);
  assert.equal(asks.quantity, 6);
  assert.ok(Math.abs(asks.notional - 599.88) < 1e-9);
  assert.equal(asks.average, asks.notional / asks.quantity);
  assert.equal(depthThrough(levels, "bid", 0.25, 101.25).quantity, 9);
  assert.equal(depthThrough([], "ask", 0.25, 100).average, null);
  assert.equal(formatStep(stepOptions(0.25)[0]), "0.25");
  assert.equal(ladder(levels, 0.25, 1, "ask")[0][0], 99.25);
});


test("overlayPoolLiquidity passes through CLOB unchanged when no curves or mid", () => {
  const clob: [number, number, number][] = [[100.01, 5, 5], [100.05, 10, 15]];
  assert.deepEqual(overlayPoolLiquidity(clob, "ask", 100, []), [
    [100.01, 5, 5, 5, 0, 5],
    [100.05, 10, 15, 10, 0, 15],
  ]);
  assert.deepEqual(overlayPoolLiquidity(clob, "ask", null, [{ longAvailableUsd: 1e6, shortAvailableUsd: 1e6, impactScaleBps: 60, minOffsetBps: 1.5 }]), [
    [100.01, 5, 5, 5, 0, 5],
    [100.05, 10, 15, 10, 0, 15],
  ]);
});

test("overlayPoolLiquidity preserves spread purity and conserves executable pool USD across steps", () => {
  const curve: PoolCurve = { longAvailableUsd: 1_000_000, shortAvailableUsd: 1_000_000, impactScaleBps: 100, minOffsetBps: 2 };
  const fine: [number, number, number][] = [
    [100.01, 2, 2],   // 1 bps -> below minOffsetBps=2 => poolSize === 0
    [100.05, 3, 5],   // 5 bps
    [100.10, 4, 9],   // 10 bps
    [100.20, 5, 14],  // 20 bps
  ];
  const coarse: [number, number, number][] = [
    [100.20, 14, 14], // 20 bps direct
  ];
  const fineOut = overlayPoolLiquidity(fine, "ask", 100, [curve]);
  const coarseOut = overlayPoolLiquidity(coarse, "ask", 100, [curve]);
  assert.equal(fineOut[0][4], 0, "tight spread level inside minOffsetBps stays pure CLOB");
  assert.ok(fineOut[3][4] > 0, "outer levels layer routed pool liquidity");
  const finePoolUsd = fineOut.reduce((s, r) => s + r[0] * r[4], 0);
  const coarsePoolUsd = coarseOut.reduce((s, r) => s + r[0] * r[4], 0);
  assert.ok(Math.abs(finePoolUsd - coarsePoolUsd) < 1e-6, "total pool USD through 20 bps conserved regardless of step");
  const sweep = unifiedDepthThrough(fineOut, "ask", 100.10);
  assert.equal(sweep.clobQuantity, 9);
  assert.ok(sweep.poolQuantity > 0);
  assert.ok(sweep.average != null && sweep.average > 100 && sweep.average <= 100.10);
});
