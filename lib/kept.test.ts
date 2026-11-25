import { test } from "node:test";
import assert from "node:assert/strict";
import { forgetKept, keep, kept } from "./kept.ts";

test("one request for reads asked together, and the answer is kept", async () => {
  forgetKept();
  let n = 0;
  const read = () => new Promise<number>((ok) => setTimeout(() => ok(++n), 5));
  const [a, b] = await Promise.all([keep("k", read), keep("k", read)]);
  assert.equal(n, 1); assert.equal(a, 1); assert.equal(b, 1);
  assert.equal(kept<number>("k"), 1);
});

test("a fresh answer is reused, an old one is read again", async () => {
  forgetKept();
  let n = 0, t = 1000;
  const read = async () => ++n;
  await keep("k", read, 2000, () => t);
  t = 2500; assert.equal(await keep("k", read, 2000, () => t), 1);
  t = 3500; assert.equal(await keep("k", read, 2000, () => t), 2);
  assert.equal(await keep("k", read, 0, () => t), 3); // no freshness asked: always read
});

test("a failed read keeps the last answer", async () => {
  forgetKept();
  await keep("k", async () => 7);
  await assert.rejects(keep("k", async () => { throw new Error("down"); }));
  assert.equal(kept<number>("k"), 7);
});
