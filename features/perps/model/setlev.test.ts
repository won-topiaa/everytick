import assert from "node:assert/strict";
import test from "node:test";
import { isoSetLeverage } from "./account.ts";
import { leverageWords } from "../setleverage.ts";

test("an isolated position's leverage is worked back from the margin it was opened with (value / leverage, + 2%)", () => {
  // the owner's NVDA long: 1.491 at 157.73, opened at 10×: 235.17 / 10 × 1.02 = 23.99 of margin
  assert.equal(isoSetLeverage(1.491, 157.73, 235.17 / 10 * 1.02), 10);
  // a market order's spread allowance on top still reads as 10×; 5× and 3× as themselves; a short too
  assert.equal(isoSetLeverage(1.491, 157.73, 235.17 / 10 * 1.02 + 0.3), 10);
  assert.equal(isoSetLeverage(-2, 100, 200 / 5 * 1.02), 5);
  assert.equal(isoSetLeverage(1, 100, 100 / 3 * 1.02), 3);
  assert.equal(isoSetLeverage(1, 100, null), null);
  assert.equal(isoSetLeverage(1, 0, 10), null);
});

test("a row shows the leverage set, fixed; the figure that moves is in the hover text", () => {
  assert.deepEqual(leverageWords({ lev: 9.8, setLev: 10 }), { text: "10×", title: "Leverage set 10× · now 9.8× (value over margin and profit; it moves with the price)" });
  assert.equal(leverageWords({ lev: 7.4, setLev: 10 }).text, "10×");
  // nothing set (a cross position this browser did not open): the moving figure, said as such
  assert.deepEqual(leverageWords({ lev: 3.25, setLev: null }), { text: "3.3×", title: "Leverage now: value over margin and profit; it moves with the price" });
  assert.deepEqual(leverageWords({ lev: null }), { text: null, title: null });
});
