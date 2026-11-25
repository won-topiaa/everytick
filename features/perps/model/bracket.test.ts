import { test } from "node:test";
import assert from "node:assert/strict";
import { bracket } from "./bracket.ts";

test("a long risks one step to make two; a short is the mirror", () => {
  assert.deepEqual(bracket(100, true, 2, 2), [104, 98]);
  assert.deepEqual(bracket(100, false, 2, 2), [96, 102]);
  const [t, s] = bracket(81.01, true, 0.125, 2);
  assert.ok(Math.abs((t - 81.01) / (81.01 - s) - 2) < 0.1, "2 to 1 within a tick of rounding");
});

test("prices are rounded to the market's tick decimals", () => {
  assert.deepEqual(bracket(0.4213, true, 0.00417, 4), [0.4296, 0.4171]);
  assert.deepEqual(bracket(72650, false, 37.4, 0), [72575, 72687]);
});

test("no exits when there is nothing to measure with, or a price would be nonsense", () => {
  assert.deepEqual(bracket(100, true, 0, 2), [0, 0]);
  assert.deepEqual(bracket(0, true, 1, 2), [0, 0]);
  assert.deepEqual(bracket(1, false, 0.6, 2), [0, 0], "a short's target at or under zero");
  assert.deepEqual(bracket(100, true, 0.001, 2), [0, 0], "a step that rounds onto the entry");
});
