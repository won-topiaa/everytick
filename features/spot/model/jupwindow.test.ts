import test from "node:test";
import assert from "node:assert/strict";
import { jupAllowed } from "./jupwindow.ts";

const lite = { windowMs: 10_000, all: 4, ask: 3, bg: 2 };
const now = 100_000;
const ago = (...s: number[]) => s.map((x) => now - x * 1000);

test("jupAllowed: loops stop first, then visitors, and a trade gets the last slot", () => {
  assert.equal(jupAllowed("bg", [], now, 0, lite), true);
  assert.equal(jupAllowed("bg", ago(1), now, 0, lite), true);
  assert.equal(jupAllowed("bg", ago(1, 2), now, 0, lite), false);
  assert.equal(jupAllowed("ask", ago(1, 2), now, 0, lite), true);
  assert.equal(jupAllowed("ask", ago(1, 2, 3), now, 0, lite), false);
  assert.equal(jupAllowed("trade", ago(1, 2, 3), now, 0, lite), true);
  assert.equal(jupAllowed("trade", ago(1, 2, 3, 4), now, 0, lite), false);
});

test("jupAllowed: calls older than the window stop counting", () => {
  assert.equal(jupAllowed("bg", ago(10.001, 11, 12, 1), now, 0, lite), true);
});

test("jupAllowed: after a 429 loops and visitors wait, a trade does not", () => {
  assert.equal(jupAllowed("bg", [], now, now + 5000, lite), false);
  assert.equal(jupAllowed("ask", [], now, now + 5000, lite), false);
  assert.equal(jupAllowed("trade", [], now, now + 5000, lite), true);
  assert.equal(jupAllowed("bg", [], now, now - 1, lite), true);
});
