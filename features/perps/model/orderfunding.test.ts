import { test } from "node:test";
import assert from "node:assert/strict";
import { walletCollateral, suggestedDeposit } from "./orderfunding.ts";
import type { CollateralAsset } from "../server/collateral-assets";
const asset = (id: string, discount = 0) => ({ id, maxDiscountBps: discount }) as CollateralAsset;
const wallet = { owner: "wallet", sol: 2, solUsd: 140, phoenixUsdc: 12, rows: [{ mint: "btc", amount: 0.01, usd: 800 }] };

test("ticket funding values spendable SOL at the discounted unit price and keeps network fees", () => {
  assert.deepEqual(walletCollateral(asset("SOL", 2000), wallet), { asset:asset("SOL", 2000), credit:56, value:1.998*56 });
  assert.equal(walletCollateral(asset("USDC"), wallet).value, 12);
  assert.equal(walletCollateral(asset("btc", 2000), wallet).value, 640);
});

test("fund only the shortfall, rounded up to one atomic unit", () => {
  assert.equal(suggestedDeposit(2.3000001, 1, 6), "2.300001");
  assert.equal(suggestedDeposit(3, 56, 9), "0.053571429");
  assert.equal(suggestedDeposit(0, 1, 6), "");
  assert.equal(suggestedDeposit(2, 0, 9), "");
});
