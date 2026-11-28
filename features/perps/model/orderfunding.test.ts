import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ORDER_SOL_KEEP,
  SOL_MINT,
  USDC_MINT,
  atomsOfUiAmount,
  suggestedDeposit,
  walletCollateral,
} from "./orderfunding.ts";
import type { CollateralAsset } from "../server/collateral-assets";

const asset = (id: string, discount = 0, symbol = id) => ({ id, symbol, maxDiscountBps: discount }) as CollateralAsset;
const wallet = { owner: "wallet", sol: 2, solUsd: 140, phoenixUsdc: 12, rows: [{ mint: "btc", amount: 0.01, usd: 800 }] };

test("ticket funding values spendable SOL at the discounted unit price and keeps network fees", () => {
  assert.deepEqual(walletCollateral(asset("SOL", 2000), wallet), { asset: asset("SOL", 2000), credit: 56, value: 1.998 * 56 });
  assert.equal(walletCollateral(asset(SOL_MINT, 2000, "SOL"), wallet).value, 1.998 * 56);
  assert.equal(walletCollateral(asset("USDC"), wallet).value, 12);
  assert.equal(walletCollateral(asset(USDC_MINT, 0, "USDC"), wallet).value, 12);
  assert.equal(walletCollateral(asset("btc", 2000), wallet).value, 640);
});

test("fund only the shortfall, rounded up to one atomic unit and clamped to maxAtoms", () => {
  assert.equal(suggestedDeposit(2.3000001, 1, 6), "2.300001");
  assert.equal(suggestedDeposit(3, 56, 9), "0.053571429");
  assert.equal(suggestedDeposit(0, 1, 6), "");
  assert.equal(suggestedDeposit(2, 0, 9), "");
  // 0.2526 SOL - 0.002 keep = 0.25060000000000004 in IEEE-754: must convert to exact 250_600_000n and never exceed maxAtoms
  const spendableSol = 0.2526 - ORDER_SOL_KEEP;
  const maxLamports = atomsOfUiAmount(spendableSol, 9);
  assert.equal(maxLamports, 250_600_000n);
  assert.equal(atomsOfUiAmount(0, 6), 0n);
  const credit = 150 * 0.8;
  assert.equal(suggestedDeposit(0.2506 * credit * 1.01, credit, 9, maxLamports), "0.2506");
});
