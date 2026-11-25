import { test } from "node:test";
import assert from "node:assert/strict";
import { aside, landing, move, settle } from "./reorder.ts";

test("a tab is taken out and put in at its new place; the rest keep their order", () => {
  assert.deepEqual(move(["a", "b", "c", "d"], 0, 2), ["b", "c", "a", "d"]);
  assert.deepEqual(move(["a", "b", "c", "d"], 3, 0), ["d", "a", "b", "c"]);
  assert.deepEqual(move(["a", "b", "c", "d"], 1, 9), ["a", "c", "d", "b"]);
  const same = ["a", "b"]; assert.equal(move(same, 1, 1), same); assert.equal(move(same, 5, 0), same);
});

test("the held tab takes a place once its leading edge passes that tab's middle, and the tabs in between step aside", () => {
  // four tabs: 60, 100, 80 and 60 wide, 2 apart
  const widths = [60, 100, 80, 60], lefts = [0, 62, 164, 246];
  assert.equal(landing(lefts, widths, 0, 0), 0);
  assert.equal(landing(lefts, widths, 0, 50), 0);          // its right edge (110) has not passed the next tab's middle (112)
  assert.equal(landing(lefts, widths, 0, 55), 1);
  assert.equal(landing(lefts, widths, 0, 400), 3);
  assert.equal(landing(lefts, widths, 3, -400), 0);
  assert.equal(landing(lefts, widths, 2, -60), 1);         // its left edge (104) is past the middle of the tab before it (112)
  assert.equal(landing(lefts, widths, 2, -40), 2);
  // a wide tab brought to the very start gets past a narrow first tab
  assert.equal(landing([0, 62], [60, 110], 1, -62), 0);
  // held from 0 over place 2: tabs 1 and 2 step left by its span; tab 3 stays
  assert.deepEqual([0, 1, 2, 3].map((i) => aside(i, 0, 2, 62)), [0, -62, -62, 0]);
  // held from 3 over place 1: tabs 1 and 2 step right
  assert.deepEqual([0, 1, 2, 3].map((i) => aside(i, 3, 1, 62)), [0, 62, 62, 0]);
  assert.deepEqual([0, 1, 2].map((i) => aside(i, 1, 1, 50)), [0, 0, 0]);
  // let go: it rests exactly where the row will draw it
  assert.equal(settle(lefts, widths, 0, 2, 2), 100 + 2 + 80 + 2);
  assert.equal(settle(lefts, widths, 3, 1, 2), -(100 + 2 + 80 + 2));
  assert.equal(settle(lefts, widths, 1, 1, 2), 0);
});
