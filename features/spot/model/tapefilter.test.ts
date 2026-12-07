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

test("a print outside the band is held; one at the market is kept", () => {
  const g = new OutlierGuard<ReturnType<typeof p>>();
  for (const x of series([1, 1.05, 0.96, 1.03, 0.98])) g.push(x);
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

test("a tightly tracking asset rejects single mis-priced hops that a memecoin band would let through", () => {
  // live cbBTC tape: prints within a few bps of ~46.9k, then routed hops at -15%, -5% and 2x
  const base = [46888, 46886, 46899, 46935, 46914, 46896, 46902, 46904];
  const out = sane(series([...base, 40011, 46897, 44427, 46905, 93868, 46931, 46950], 30));
  assert.ok(out.every((x) => Math.abs(x.price / 46900 - 1) < 0.01));
  assert.equal(out.length, base.length + 4);
});

test("a tight asset that really reprices is followed once a second trade confirms it", () => {
  const out = sane(series([100, 100.1, 99.9, 100, 100.05, 92, 91.5, 91.8]));
  assert.deepEqual(out.map((x) => x.price), [100, 100.1, 99.9, 100, 100.05, 92, 91.5, 91.8]);
});

test("one wallet's mis-priced sell+buy pair does not confirm itself", () => {
  const w = (time: number, price: number, wallet: string) => ({ time, price, quote: 20, wallet });
  const tape = [1, 1.01, 0.99, 1, 1.02, 1].map((x, i) => w(i * 1000, x * 4e-4, `u${i}`));
  const out = sane([...tape, w(7000, 5.7e-3, "bot"), w(7000, 5.6e-3, "bot"), w(9000, 3.95e-4, "u7"), w(9500, 5.0e-3, "u8"), w(9600, 5.1e-3, "u9")]);
  assert.deepEqual(out.map((x) => x.wallet), ["u0", "u1", "u2", "u3", "u4", "u5", "u7", "u8", "u9"]);
});

test("a stray print right after a confirmed move is still checked", () => {
  const at = (time: number, price: number) => ({ time, price, quote: 20, wallet: `w${time}` });
  const before = [1, 1.01, 0.99, 1, 1.01, 0.99, 1, 1].map((x, i) => at(i * 1000, x));
  const moved = [at(9000, 0.8), at(9100, 0.81)];
  const out = sane([...before, ...moved, at(9500, 0.19), at(9600, 0.81), at(9700, 0.8)]);
  assert.equal(out.length, before.length + 4);
  assert.ok(out.every((x) => x.price > 0.5));
});
