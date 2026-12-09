import test from "node:test";
import assert from "node:assert/strict";
import { displayAmount, rawFromBudget, rawPayment } from "./convertamount.ts";
test("wallet swap amounts use each mint's units, including scaled and large balances", () => {
  assert.equal(rawPayment("0.01", { decimals: 9, multiplier: 1 }), 10000000n);
  assert.equal(rawPayment("0.0000001", { decimals: 6, multiplier: 1 }), null);
  const token = { decimals: 8, multiplier: 1.0025 };
  assert.equal(rawPayment("1.0025", token), 100000000n);
  assert.equal(displayAmount(100000000n, token), "1.0025");
  assert.equal(rawFromBudget(1.0025e-7, 1, token), 10n);
  assert.equal(rawPayment("9007199254.740993", { decimals: 6, multiplier: 1 }), 9007199254740993n);
  assert.equal(rawPayment("18446744073709551616", { decimals: 0, multiplier: 1 }), null);
});
