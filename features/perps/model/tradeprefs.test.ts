import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TRADE_PREFS,
  normalizeSlippagePct,
  shouldConfirmOrder,
  slippageFraction,
} from "./tradeprefs.ts";

test("normalizeSlippagePct clamps custom slippage safely between 0.05% and 5%", () => {
  assert.equal(normalizeSlippagePct("0.5"), "0.5");
  assert.equal(normalizeSlippagePct("0.001"), "0.05");
  assert.equal(normalizeSlippagePct("12.5%"), "5");
  assert.equal(normalizeSlippagePct("abc"), "1");
  assert.ok(Math.abs(slippageFraction("0.5") - 0.005) < 1e-9);
});

test("shouldConfirmOrder distinguishes Market/TWAP vs Limit/Stop/Scale confirmations like OKX", () => {
  assert.equal(shouldConfirmOrder(DEFAULT_TRADE_PREFS, "market"), false);
  assert.equal(shouldConfirmOrder(DEFAULT_TRADE_PREFS, "limit"), false);
  assert.equal(shouldConfirmOrder({ confirmMarket: true, confirmLimit: false }, "market"), true);
  assert.equal(shouldConfirmOrder({ confirmMarket: true, confirmLimit: false }, "twap"), true);
  assert.equal(shouldConfirmOrder({ confirmMarket: true, confirmLimit: false }, "limit"), false);
  assert.equal(shouldConfirmOrder({ confirmMarket: false, confirmLimit: true }, "limit"), true);
  assert.equal(shouldConfirmOrder({ confirmMarket: false, confirmLimit: true }, "stop"), true);
  assert.equal(shouldConfirmOrder({ confirmMarket: false, confirmLimit: true }, "scale"), true);
  assert.equal(shouldConfirmOrder({ confirmMarket: true, confirmLimit: true }, "chase"), false);
});
