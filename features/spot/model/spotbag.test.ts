import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applySpotFill, computeSpotPnl } from "./spotbag.ts";

describe("spotbag weighted-average cost & PnL", () => {
  it("computes weighted average entry across multiple buys and partial sells", () => {
    let lot = applySpotFill(null, "buy", 100, 10, 1); // $0.10 avg
    lot = applySpotFill(lot, "buy", 100, 30, 2); // $0.20 avg (200 qty, $40 cost)
    assert.equal(lot.qty, 200);
    assert.equal(lot.costUsd, 40);

    // Price moves to $0.30 -> +50% (+$20)
    const pnl1 = computeSpotPnl(lot, 200, 0.3);
    assert.ok(Math.abs((pnl1.avgEntryUsd || 0) - 0.2) < 1e-9);
    assert.ok(Math.abs((pnl1.unrealizedPnlUsd || 0) - 20) < 1e-9);
    assert.ok(Math.abs((pnl1.unrealizedPnlPct || 0) - 50) < 1e-9);

    // Sell 50% (100 tokens) at $0.30 ($30 proceeds vs $20 basis = +$10 realized)
    lot = applySpotFill(lot, "sell", 100, 30, 3);
    assert.equal(lot.qty, 100);
    assert.ok(Math.abs(lot.costUsd - 20) < 1e-9);
    assert.ok(Math.abs(lot.realizedUsd - 10) < 1e-9);
  });

  it("resets remaining basis to zero on full sell", () => {
    const lot1 = applySpotFill(null, "buy", 50, 100, 1);
    const lot2 = applySpotFill(lot1, "sell", 50, 150, 2);
    assert.equal(lot2.qty, 0);
    assert.equal(lot2.costUsd, 0);
    assert.ok(Math.abs(lot2.realizedUsd - 50) < 1e-9);
  });
});
