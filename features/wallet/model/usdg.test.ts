import test from "node:test";
import assert from "node:assert/strict";
import { computeUnifiedDollar, planDollarFunding } from "./usdg.ts";

test("computeUnifiedDollar combines wallet USDC, wallet USDG, and free Phoenix margin into one $ balance", () => {
  const b = computeUnifiedDollar({ walletUsdc: 20, walletUsdg: 100, freeMarginUsdc: 55 });
  assert.equal(b.walletDollarUsd, 120);
  assert.equal(b.totalUsd, 175);
});

test("planDollarFunding converts only exact needed USDG ($30 of $100) and keeps remaining $70 USDG parked", () => {
  const plan = planDollarFunding({ neededUsd: 30, walletUsdc: 0, walletUsdg: 100, freeMarginUsdc: 0 });
  assert.equal(plan.ok, true);
  assert.equal(plan.useWalletUsdc, 0);
  assert.equal(plan.convertUsdg, 30.01);
  assert.equal(plan.pullMarginUsdc, 0);
  assert.equal(Number(plan.remainingUsdg.toFixed(2)), 69.99);
});

test("planDollarFunding spends wallet USDC first, then exact USDG deficit, then free Phoenix margin", () => {
  const p1 = planDollarFunding({ neededUsd: 40, walletUsdc: 50, walletUsdg: 100, freeMarginUsdc: 200 });
  assert.equal(p1.ok, true);
  assert.equal(p1.convertUsdg, 0);
  assert.equal(p1.pullMarginUsdc, 0);
  assert.equal(p1.remainingUsdg, 100);

  const p2 = planDollarFunding({ neededUsd: 150, walletUsdc: 20, walletUsdg: 80, freeMarginUsdc: 100 });
  assert.equal(p2.ok, true);
  assert.equal(p2.useWalletUsdc, 20);
  assert.equal(p2.convertUsdg, 80);
  assert.equal(p2.remainingUsdg, 0);
  assert.equal(p2.pullMarginUsdc, 50.01);

  const p3 = planDollarFunding({ neededUsd: 250, walletUsdc: 20, walletUsdg: 80, freeMarginUsdc: 100 });
  assert.equal(p3.ok, false);
  assert.equal(p3.shortfall, 50);
});
