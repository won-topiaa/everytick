import assert from "node:assert/strict";
import test from "node:test";
import { breakevenPrice, everytickFeeUsd, takesLiquidity } from "./fee.ts";

test("a market order pays the builder fee and a resting order does not", () => {
  assert.equal(everytickFeeUsd(10_000, 2, takesLiquidity("market", "gtc")), 2);
  assert.equal(everytickFeeUsd(10_000, 2, takesLiquidity("limit", "gtc")), 0);
  assert.equal(everytickFeeUsd(10_000, 2, takesLiquidity("limit", "ioc")), 2);
  assert.equal(everytickFeeUsd(10_000, null, true), 0);
});

test("breakeven includes the builder fee on the taker entry and the taker exit", () => {
  const price = breakevenPrice(100, "long", 0.00035, 0.00035, 0.0002, 0.0002);
  assert.ok(Math.abs(price - 100.11) < 1e-9);
});
