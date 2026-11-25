import test from "node:test";
import assert from "node:assert/strict";
import { OutlierGuard, sane } from "./tapefilter.ts";

const p = (time: number, price: number, quote = 500) => ({ time, price, quote });
const series = (prices: number[], quote = 500) => prices.map((x, i) => p(i * 1000, x, quote));

test("a lone print 70x off the market never reaches the chart", () => {
  const out = sane(series([1, 1.01, 0.99, 1, 1.02, 72, 1.01, 1]));
  assert.deepEqual(out.map((x) => x.price), [1, 1.01, 0.99, 1, 1.02, 1.01, 1]);
});

test("a real 4x move is kept once a second trade confirms it, in order", () => {
  const out = sane(series([1, 1, 1, 1, 1, 4, 4.2, 4.4, 4.1]));
  assert.deepEqual(out.map((x) => x.price), [1, 1, 1, 1, 1, 4, 4.2, 4.4, 4.1]);
});

test("the first trades of a launch are never held back", () => {
  const out = sane(series([1, 3, 9, 20, 60]));
  assert.equal(out.length, 5);
});

test("dust far from the market is dropped; dust at the market is kept", () => {
  const g = new OutlierGuard<ReturnType<typeof p>>();
  for (const x of series([1, 1, 1, 1, 1])) g.push(x);
  assert.equal(g.push(p(6000, 1.5, 5)).length, 0);
  assert.equal(g.push(p(7000, 1.1, 5)).length, 1);
});

test("after a long silence the old price is no reference", () => {
  const g = new OutlierGuard<ReturnType<typeof p>>();
  for (const x of series([1, 1, 1, 1, 1])) g.push(x);
  assert.equal(g.push(p(20 * 60_000, 5)).length, 1);
});

test("two unrelated outliers in a row do not confirm each other", () => {
  const out = sane(series([1, 1, 1, 1, 1, 50, 0.01, 1, 1]));
  assert.deepEqual(out.map((x) => x.price), [1, 1, 1, 1, 1, 1, 1]);
});
