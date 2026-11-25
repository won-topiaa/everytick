import test from "node:test";
import assert from "node:assert/strict";
import { lendingBalance, trackedValue } from "./account-value.ts";

test("counts wallet receipts once and subtracts outstanding principal across obligations", () => {
  const lending = lendingBalance([{ refreshedStats: { userTotalDeposit: "18", userTotalBorrow: "7" } },
    { state: { depositedValueSf: String(4n << 60n), borrowedAssetsMarketValueSf: String(2n << 60n) } }]);
  assert.deepEqual(lending, { suppliedUsd: 22, borrowedUsd: 9 });
  assert.equal(trackedValue(120, 30, lending), 163);
  assert.equal(trackedValue(5, 0, { suppliedUsd: 0, borrowedUsd: 10 }), -5);
});

test("an unreadable source is different from an empty account", () => {
  assert.throws(() => lendingBalance([{ refreshedStats: { userTotalDeposit: 0 } }]));
  assert.throws(() => lendingBalance([{ refreshedStats: { userTotalDeposit: 10, userTotalBorrow: " " } }]));
  assert.equal(trackedValue(100, 0, null), null);
  assert.equal(trackedValue(100, null, lendingBalance([])), null);
  assert.equal(trackedValue(0, 0, lendingBalance([])), 0);
});
