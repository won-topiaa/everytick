import test from "node:test";
import assert from "node:assert/strict";
import { onceForOrder } from "./order-confirmation.ts";
test("each click is single use, including overlapping and failed signing attempts", async () => {
  const bytes = new Uint8Array(1); let called = 0;
  const sign = onceForOrder(async b => { called++; return b; }, () => true, Date.now() + 30000);
  const pending = sign(bytes); await assert.rejects(sign(bytes)); await pending; assert.equal(called, 1);
  const failed = onceForOrder(async () => { throw Error("declined"); }, () => true, Date.now() + 30000);
  await assert.rejects(failed(bytes), /declined/); await assert.rejects(failed(bytes), /expired/);
});
test("wallet changes and expired orders cannot use a captured click", async () => {
  const bytes = new Uint8Array(); let called = false;
  for (const [valid, exp] of [[false, Infinity], [true, Date.now()]] as const) {
    const sign = onceForOrder(async b => { called = true; return b; }, () => valid, exp);
    await assert.rejects(sign(bytes));
  }
  assert.equal(called, false);
});
