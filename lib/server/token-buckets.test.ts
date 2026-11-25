import test from "node:test";
import assert from "node:assert/strict";
import { TokenBuckets } from "./token-buckets.ts";

test("capacity preserves outstanding limits and recycles refilled entries", () => {
  const limits = new TokenBuckets(2);
  assert.equal(limits.take("slow", 2, 0.1, 2, 1000), true);
  assert.equal(limits.take("fast", 1, 1, 1, 1000), true);
  assert.equal(limits.take("new", 1, 1, 1, 1000), false);
  assert.equal(limits.take("new", 1, 1, 1, 2000), true);
  assert.equal(limits.take("slow", 1, 0.1, 2, 2000), false);
  assert.equal(limits.take("slow", 1, 0.1, 2, 11000), true);
  assert.equal(limits.take("slow", 1, 0.1, 2, 10500), false);
  assert.equal(limits.take("bad", 1, NaN, 2, 20000), false);
});
