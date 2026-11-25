import test from "node:test";
import assert from "node:assert/strict";
import { countAt, easeOut, flipPlan, worthCounting } from "./motionmath.ts";

test("a count starts at the old figure, ends exactly on the new one, and is most of the way early", () => {
  assert.equal(countAt(1515, 1530, 0, 400), 1515);
  assert.equal(countAt(1515, 1530, 400, 400), 1530);
  assert.equal(countAt(1515, 1530, 900, 400), 1530);
  assert.equal(countAt(1515, 1530, 10, 0), 1530);
  const mid = countAt(0, 100, 200, 400);
  assert.ok(mid > 80 && mid < 95, "ease-out: " + mid);
  assert.ok(countAt(100, 0, 200, 400) < 20, "and the same going down");
  assert.equal(easeOut(-1), 0);
  assert.equal(easeOut(2), 1);
});

test("what is worth counting", () => {
  assert.equal(worthCounting(1515, 1530, false), true);
  assert.equal(worthCounting(1515, 1515, true), false);
  assert.equal(worthCounting(1_204_000, 1_204_900, true), false, "both are written $1.2M");
  assert.equal(worthCounting(null, 10, false), false, "from nothing: it appears");
  assert.equal(worthCounting(10, null, false), false);
  assert.equal(worthCounting(10, NaN, false), false);
});

test("rows that changed place slide from where they were; new ones arrive; far travellers arrive too", () => {
  const before = new Map([["a", { x: 0, y: 0 }], ["b", { x: 0, y: 100 }], ["c", { x: 0, y: 200 }], ["z", { x: 0, y: 3900 }]]);
  // a new row on top pushes a and b down one place; c left; z jumped from the bottom to third
  const after = new Map([["n", { x: 0, y: 0 }], ["a", { x: 0, y: 100 }], ["b", { x: 0, y: 200 }], ["z", { x: 0, y: 300 }]]);
  const plan = flipPlan(before, after, 800);
  assert.deepEqual(plan.moved, [{ key: "a", dx: 0, dy: -100 }, { key: "b", dx: 0, dy: -100 }]);
  assert.deepEqual(plan.entered, ["n", "z"]);
  assert.deepEqual(flipPlan(before, before, 800), { moved: [], entered: [] });
  assert.deepEqual(flipPlan(new Map(), after, 800).entered, ["n", "a", "b", "z"]);
});
