import { test } from "node:test";
import assert from "node:assert/strict";
import { AXIOM_LOWEST_NET_BPS, LOW_LEV_FEE_BPS, PERP_FEE_BPS, SWAP_FEE_BPS, oneFee, pctOf, unifiedPerpFeeUsd } from "./model.ts";

test("the swap fee is under Axiom's lowest tier, and a perp order's is a small part of it", () => {
  assert.ok(SWAP_FEE_BPS < AXIOM_LOWEST_NET_BPS); assert.ok(PERP_FEE_BPS > 0 && PERP_FEE_BPS <= 5);
  assert.equal(LOW_LEV_FEE_BPS, PERP_FEE_BPS);
  assert.equal(unifiedPerpFeeUsd(10_000), 2);
  assert.equal(unifiedPerpFeeUsd(0), null);
  assert.equal(pctOf(SWAP_FEE_BPS), "0.7%"); assert.equal(pctOf(PERP_FEE_BPS), "0.02%"); assert.equal(pctOf(100), "1%");
});
test("one fee line: the venue's and ours added; ours only when the order takes liquidity", () => {
  const taker = oneFee(10_000, 0.00035, 2, true);
  assert.ok(Math.abs(taker.usd! - 5.5) < 1e-9); assert.ok(Math.abs(taker.rate - 0.00055) < 1e-12); assert.equal(taker.parts, "Venue 0.035% + everytick 0.02%");
  const maker = oneFee(10_000, 0.00005, 2, false);
  assert.ok(Math.abs(maker.usd! - 0.5) < 1e-9); assert.equal(maker.parts, "Venue 0.005% + everytick 0.00%");
  assert.equal(oneFee(null, 0.00035, 2, true).usd, null); assert.equal(oneFee(100, 0.00035, null, true).rate, 0.00035);
});
