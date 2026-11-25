import { test } from "node:test";
import assert from "node:assert/strict";
import { cap } from "./bounded.ts";

test("a capped map drops its oldest entries past the limit, down to 90%", () => {
  const m = new Map<number, number>();
  for (let i = 0; i < 100; i++) { m.set(i, i); cap(m, 100); }
  assert.equal(m.size, 100);
  m.set(100, 100); cap(m, 100);
  assert.equal(m.size, 90);
  assert.equal(m.has(0), false); assert.equal(m.has(10), false); assert.equal(m.has(11), true); assert.equal(m.has(100), true);
});
