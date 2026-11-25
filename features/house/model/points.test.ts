import { test } from "node:test";
import assert from "node:assert/strict";
import { season, POINTS_PER_FEE_USD } from "./points.ts";

test("points are fees paid times 100, inside the season, ranked by fees with a fixed tie order", () => {
  const fees = [
    { wallet: "B", at: 200, feeUsd: 2, kind: "swap" }, { wallet: "A", at: 300, feeUsd: 1.5, kind: "perps-phoenix" },
    { wallet: "A", at: 400, feeUsd: 0.5, kind: "swap" }, { wallet: "C", at: 50, feeUsd: 9, kind: "swap" }, { wallet: "D", at: 500, feeUsd: 0, kind: "swap" },
  ];
  const b = season(fees, 100, 1000);
  assert.equal(POINTS_PER_FEE_USD, 100);
  assert.deepEqual(b.top.map((r) => [r.rank, r.wallet, r.points]), [[1, "A", 200], [2, "B", 200]]);
  assert.equal(b.issued, 400); assert.equal(b.wallets, 2);
  assert.equal(b.of.get("C"), undefined);
});
test("the same fees always give the same board", () => {
  const fees = Array.from({ length: 50 }, (_, i) => ({ wallet: "W" + (i % 7), at: i, feeUsd: (i % 5) + 0.25, kind: "swap" }));
  assert.deepEqual(season(fees, 0, 100).top, season([...fees].reverse(), 0, 100).top);
});
