import test from "node:test";
import assert from "node:assert/strict";
import {
  computeMaxOrderBase,
  effectiveAvailableForShortfall,
  levStopFraction,
  levToSliderPos,
  leverageStops,
  minOrderBaseFor,
  resolveUnifiedCollateral,
  sliderPosToLev,
  snapOrderPrice,
} from "./ticketsize.ts";

test("leverageStops aligns every tick mark 1:1 with piecewise slider coordinates", () => {
  const stops25 = leverageStops(25, 1);
  assert.deepEqual(stops25, [1, 2, 3, 5, 10, 20, 25]);

  stops25.forEach((lev, idx) => {
    const expectedFrac = idx / (stops25.length - 1);
    assert.ok(Math.abs(levStopFraction(lev, stops25) - expectedFrac) < 1e-9);
    const pos = levToSliderPos(lev, stops25);
    assert.equal(sliderPosToLev(pos, stops25, 1), lev);
  });

  // Intermediate leverage values map proportionally between neighboring ticks
  const pos4 = levToSliderPos(4, stops25);
  assert.ok(pos4 > levToSliderPos(3, stops25) && pos4 < levToSliderPos(5, stops25));
  assert.equal(sliderPosToLev(pos4, stops25, 1), 4);
});

test("resolveUnifiedCollateral reads wallet SOL even when dust USDC is present or collateral registry is loading", () => {
  // Exact scenario reported by trader: ~$0.25 USDC dust + 1.002 SOL ($150/SOL) in wallet
  const wallet = {
    owner: "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9",
    phoenixUsdc: 0.25,
    sol: 1.002,
    solUsd: 150.3,
    rows: [],
  };

  const cross = resolveUnifiedCollateral({ margin: "cross", wallet, registryAssets: null, shortfall: 0 });
  assert.equal(cross.bestWallet?.asset.id, "SOL");
  // 1.000 spendable SOL * $150 * 80% collateral weight = $120.00 (dust $0.25 < $1 excluded so 100% Max stays 1-TX)
  assert.ok(Math.abs(cross.walletPowerUsd - 120) < 0.01);
  assert.equal(cross.walletSummary, "$0.25 USDC + 1.000 SOL ($150.00)");

  // When trader holds both $50 USDC and 1.002 SOL ($120 credit), both count on Cross margin
  const both = resolveUnifiedCollateral({
    margin: "cross",
    wallet: { ...wallet, phoenixUsdc: 50 },
    registryAssets: null,
    shortfall: 0,
  });
  assert.ok(Math.abs(both.walletPowerUsd - 170) < 0.01);

  // Fallback solMarkUsd works even when wallet.solUsd is temporarily null
  const fallbackMark = resolveUnifiedCollateral({
    margin: "cross",
    wallet: { ...wallet, solUsd: null },
    registryAssets: null,
    solMarkUsd: 150,
    shortfall: 0,
  });
  assert.ok(Math.abs(fallbackMark.walletPowerUsd - 120) < 0.01);
});

test("computeMaxOrderBase respects chosen 3x leverage instead of jumping to 25x market maxLeverage", () => {
  const at3x = computeMaxOrderBase({
    buyingPowerUsd: 120,
    priceUsd: 150,
    leverage: 3,
    feeRate: 0.0005,
    slippageRate: 0.01,
    isMarket: true,
  });
  // At 3x on $120 collateral, max notional is ~$350 (NOT $0.25 * 25x = $6.30 and NOT $120 * 25x = $3,000!)
  assert.ok(at3x.maxNotionalUsd != null && at3x.maxNotionalUsd > 340 && at3x.maxNotionalUsd < 360);

  const at10x = computeMaxOrderBase({
    buyingPowerUsd: 120,
    priceUsd: 150,
    leverage: 10,
    feeRate: 0.0005,
    slippageRate: 0.01,
    isMarket: true,
  });
  assert.ok(at10x.maxNotionalUsd != null && at10x.maxNotionalUsd > 1150 && at10x.maxNotionalUsd < 1200);

  // Deep limit order below mark reserves mark-based CLOB initial margin so Phoenix simulation never rejects for InsufficientMargin
  const deepLimit = computeMaxOrderBase({
    buyingPowerUsd: 10,
    priceUsd: 150,
    markUsd: 200,
    leverage: 20,
    feeRate: 0,
    slippageRate: 0.01,
    isMarket: false,
  });
  assert.ok(deepLimit.maxBase != null && deepLimit.maxBase <= 1.0);

  // Isolated limit order includes 1.012 subaccount transfer cushion
  const isoLimit = computeMaxOrderBase({
    buyingPowerUsd: 10,
    priceUsd: 100,
    markUsd: 100,
    leverage: 10,
    feeRate: 0,
    slippageRate: 0.01,
    isMarket: false,
    isolated: true,
  });
  assert.ok(isoLimit.costRate > 0.101);
});

test("minOrderBaseFor, snapOrderPrice, and effectiveAvailableForShortfall guard sub-lot and race edge cases", () => {
  assert.equal(minOrderBaseFor(4), 0.0001);
  assert.equal(minOrderBaseFor(2), 0.01);
  assert.equal(minOrderBaseFor(0), 1);

  assert.equal(snapOrderPrice(145.126, 0.01, 2), 145.13);
  assert.equal(snapOrderPrice(95123.4, 0.5, 1), 95123.5);
  assert.equal(snapOrderPrice(0.00001236, 0.0000001, 7), 0.0000124);

  // While initial account read is still pending, shortfall stays null; once grace expires with wallet power > 0, falls back to 0 so order funds from wallet
  assert.equal(effectiveAvailableForShortfall(null, 50, true), null);
  assert.equal(effectiveAvailableForShortfall(null, 50, false), 0);
  assert.equal(effectiveAvailableForShortfall(12.5, 50, false), 12.5);
});
