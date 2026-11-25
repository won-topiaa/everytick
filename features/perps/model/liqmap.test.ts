import { test } from "node:test";
import assert from "node:assert/strict";
import { bars, buildMap, cellLow, cellOf, forcedCloses, mergedCells, thinned, within, type LiqLevel } from "./liqmap.ts";

const L = (venue: "phoenix" | "jupiter", side: "long" | "short", notional: number, liq: number | null): LiqLevel => ({ venue, side, notional, liq });

test("the grid is fixed: the same price is the same cell whatever the mark", () => {
  assert.equal(cellOf(60.2), cellOf(60.3)); assert.notEqual(cellOf(60), cellOf(61));
  assert.ok(cellLow(cellOf(60)) <= 60 && cellLow(cellOf(60) + 1) > 60);
  assert.ok(Math.abs(cellLow(cellOf(60) + 1) / cellLow(cellOf(60)) - 1 - 0.005) < 1e-4);
});

test("a map holds each venue's positions and only the levels on their own side of the mark", () => {
  const m = buildMap("SOL", 1000, 70, [L("phoenix", "long", 100_000, 66.2), L("phoenix", "long", 50_000, 66.3), L("phoenix", "short", 30_000, 75), L("phoenix", "long", 10_000, null),
    L("jupiter", "long", 2_000_000, 60), L("jupiter", "long", 5_000, 71), L("jupiter", "short", 400_000, 73.2), L("jupiter", "short", 0, 80)]);
  assert.deepEqual(m.venues.phoenix, { longUsd: 160_000, shortUsd: 30_000, positions: 4, levels: 3 });
  assert.deepEqual(m.venues.jupiter, { longUsd: 2_005_000, shortUsd: 400_000, positions: 3, levels: 2 });   // the long "liquidated" above the mark is no level
  assert.deepEqual(m.cells.phoenix![0], [cellOf(66.2), 150_000, 0]);
  assert.equal(mergedCells(m).reduce((k, c) => k + c[1] + c[2], 0), 2_580_000);
  assert.equal(mergedCells(m, ["phoenix"]).length, 2);
  // a 6% fall reaches the longs at 66 and not the one at 60; a 5% rise reaches the short at 73.2 and not 75
  assert.deepEqual(within(m, 0.06), { longs: 150_000, shorts: 400_000 });
  assert.deepEqual(within(m, 0.15), { longs: 2_150_000, shorts: 430_000 });
  assert.deepEqual(within(m, 0.15, ["phoenix"]), { longs: 150_000, shorts: 30_000 });
  // the same map read from where the price went later
  assert.equal(within(m, 0.02, undefined, 61).longs, 2_000_000);
});

test("the drawing spans what nine tenths of the dollars need, and no less than a quarter each way", () => {
  const m = buildMap("SOL", 0, 100, [L("jupiter", "long", 900_000, 95), L("jupiter", "short", 50_000, 104), L("jupiter", "long", 1_000, 20)]);
  const d = bars(m, 40);
  assert.ok(Math.abs(d.lo - 75) < 1e-9 && Math.abs(d.hi - 125) < 1e-9);
  assert.equal(d.bars.length, 40);
  assert.equal(d.bars.reduce((k, b) => k + b.longUsd + b.shortUsd, 0), 950_000);        // the level at 20 is off the drawing
  const wide = bars(buildMap("SOL", 0, 100, [L("jupiter", "long", 900_000, 50)]), 40);
  assert.ok(wide.lo < 50 && wide.lo > 5);
});

test("history thins to one map an hour past thirty days", () => {
  const now = 100 * 86_400, old = now - 40 * 86_400, base = Math.floor(old / 3600) * 3600;
  const times = [base, base + 300, base + 600, base + 3600, base + 3900, now - 86_400, now - 86_100];
  assert.deepEqual(thinned(times, now), [base + 300, base + 600, base + 3900]);
  assert.deepEqual(thinned([], now), []);
});

test("a position gone at a price past its level is taken as liquidated; one closed away from it is not", () => {
  const held = [
    { key: "a", venue: "jupiter" as const, symbol: "SOL", side: "long" as const, notional: 100_000, liq: 66, trader: "A" },
    { key: "b", venue: "jupiter" as const, symbol: "SOL", side: "long" as const, notional: 50_000, liq: 60, trader: "B" },
    { key: "c", venue: "phoenix" as const, symbol: "SOL", side: "short" as const, notional: 40_000, liq: 71, trader: "C" },
    { key: "d", venue: "phoenix" as const, symbol: "SOL", side: "long" as const, notional: 30_000, liq: 66.1, trader: "D" },
  ];
  const after = new Map([["d", 30_000]]);               // a, b and c are gone; d is still there
  const out = forcedCloses(held, after, () => ({ lo: 65.9, hi: 70 }), 500);
  assert.deepEqual(out.map((f) => f.trader), ["A"]);    // b closed far above its level, c's level was not reached, d is open
  assert.equal(out[0].notional, 100_000); assert.equal(out[0].mark, 65.9);
  assert.equal(forcedCloses(held, after, () => null, 500).length, 0);
});
