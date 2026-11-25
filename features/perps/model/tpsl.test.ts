import { test } from "node:test";
import assert from "node:assert/strict";
import { priceAt, worthAt } from "./tpsl.ts";

test("a long's take-profit and stop are worth what the move times the size is, and the percent is of the margin", () => {
  // 2 SOL long at 100, 10×: TP 105 gains $10, which is 50% of the $20 margin; SL 98 loses $4 (20%)
  assert.equal(worthAt(105, 100, 2, 10, 1, "usd"), 10);
  assert.ok(Math.abs(worthAt(105, 100, 2, 10, 1, "pct")! - 50) < 1e-9);
  assert.equal(worthAt(98, 100, 2, 10, 1, "usd"), 4);
  assert.ok(Math.abs(worthAt(98, 100, 2, 10, 1, "pct")! - 20) < 1e-9);
});

test("typing a gain or a loss gives back the price, for longs and shorts", () => {
  assert.equal(priceAt(10, 1, 100, 2, 10, 1, "usd"), 105);
  assert.equal(priceAt(4, -1, 100, 2, 10, 1, "usd"), 98);
  assert.equal(priceAt(10, 1, 100, 2, 10, -1, "usd"), 95);      // a short gains as price falls
  assert.equal(priceAt(4, -1, 100, 2, 10, -1, "usd"), 102);
  assert.equal(priceAt(50, 1, 100, 2, 10, 1, "pct"), 105);
  assert.equal(priceAt(20, -1, 100, 2, 10, -1, "pct"), 102);
});

test("nothing is made up: no size for dollars, no entry, a loss past zero", () => {
  assert.equal(worthAt(105, 100, 0, 10, 1, "usd"), null);
  assert.equal(priceAt(10, 1, 100, 0, 10, 1, "usd"), null);
  assert.equal(priceAt(10, 1, 0, 2, 10, 1, "usd"), null);
  assert.equal(priceAt(300, -1, 100, 2, 10, 1, "usd"), null);     // losing $300 on 2 at 100 needs a price below zero
});

test("signed for its field: a take profit below a long's entry reads as a negative gain, a stop above it as a negative loss", () => {
  assert.equal(worthAt(95, 100, 2, 10, 1, "usd", 1), -10);
  assert.equal(worthAt(105, 100, 2, 10, 1, "usd", 1), 10);
  assert.equal(worthAt(98, 100, 2, 10, 1, "usd", -1), 4);
  assert.equal(worthAt(102, 100, 2, 10, 1, "usd", -1), -4);   // a stop that locks in profit
  assert.equal(worthAt(95, 100, 2, 10, -1, "usd", 1), 10);    // a short's take profit below entry is a gain
});
