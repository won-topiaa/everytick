import test from "node:test";
import assert from "node:assert/strict";
import { computeMarginPullPlan, readFreeCrossUsdc } from "./unified-margin.ts";

test("readFreeCrossUsdc returns full cross USDC when flat", () => {
  const res = readFreeCrossUsdc({
    state: { snapshot: { subaccounts: [{ subaccountIndex: 0, collateral: "512340000", positions: [], orders: [] }] } },
  });
  assert.equal(res.freeUsdc, 512.34);
  assert.equal(res.totalCrossUsdc, 512.34);
  assert.equal(res.hasOpenPerps, false);
});

test("readFreeCrossUsdc conservatively reserves margin when perp positions are open", () => {
  const res = readFreeCrossUsdc({
    decimals: { SOL: 3 },
    state: {
      snapshot: {
        subaccounts: [{
          subaccountIndex: 0,
          collateral: "1000000000", // $1000
          positions: [{ symbol: "SOL", basePositionLots: "10000", entryPriceUsd: 100 }], // 10 SOL * $100 = $1000 notional -> $250 reserved
          orders: [],
        }],
      },
    },
  });
  assert.equal(res.freeUsdc, 750);
  assert.equal(res.hasOpenPerps, true);
});

test("readFreeCrossUsdc returns 0 safely if open position decimals are missing", () => {
  const res = readFreeCrossUsdc({
    state: {
      snapshot: {
        subaccounts: [{
          subaccountIndex: 0,
          collateral: "500000000",
          positions: [{ symbol: "SOL", basePositionLots: "5000", entryPriceUsd: 100 }],
          orders: [],
        }],
      },
    },
  });
  assert.equal(res.freeUsdc, 0);
  assert.equal(res.hasOpenPerps, true);
});

test("computeMarginPullPlan avoids pull when wallet suffices, pulls exact shortfall + cushion when needed, rejects overflow", () => {
  const enough = computeMarginPullPlan({ neededUsdc: 50, walletUsdc: 80, freeMarginUsdc: 200 });
  assert.equal(enough.ok, true);
  assert.equal(enough.pullUsdc, 0);
  assert.equal(enough.totalAvailable, 280);

  const pull = computeMarginPullPlan({ neededUsdc: 100, walletUsdc: 20, freeMarginUsdc: 200 });
  assert.equal(pull.ok, true);
  assert.equal(pull.pullUsdc, 80.01);
  assert.equal(pull.totalAvailable, 220);

  const capped = computeMarginPullPlan({ neededUsdc: 100, walletUsdc: 20, freeMarginUsdc: 80 });
  assert.equal(capped.ok, true);
  assert.equal(capped.pullUsdc, 80);

  const short = computeMarginPullPlan({ neededUsdc: 150, walletUsdc: 20, freeMarginUsdc: 80 });
  assert.equal(short.ok, false);
  assert.equal(short.shortfall, 50);
});
