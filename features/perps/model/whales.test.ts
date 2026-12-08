import { test } from "node:test";
import assert from "node:assert/strict";
import { isSaneWhalePos, sanitizeWhale } from "./whales.ts";

test("rejects unscaled 10000x whale positions (EibQ BTC $3.88B regression) and missing marks", () => {
  // Exact live EibQ...89Yj corrupted row from cold-boot baseLotsDecimals=0 bug
  assert.equal(
    isSaneWhalePos({ symbol: "BTC", size: -52821, notional: 3_879_015_777, entry: 73437, mark: null, pnl: null }, 375_525, 50),
    false,
  );
  // Even if mark were present, 10,330x leverage on $375k collateral is physically impossible
  assert.equal(
    isSaneWhalePos({ symbol: "BTC", size: -52821, notional: 3_879_015_777, entry: 73437, mark: 61545, pnl: 628_000_000 }, 375_525, 50),
    false,
  );
  // Properly scaled -5.2821 BTC ($325k notional on $375k collateral) passes
  assert.equal(
    isSaneWhalePos({ symbol: "BTC", size: -5.2821, notional: 325_086, entry: 73437, mark: 61545, pnl: 62_815 }, 375_525, 50),
    true,
  );
  // Legitimate high-leverage FX whale ($6.96M EURUSD on $93k collateral = ~75x) passes
  assert.equal(
    isSaneWhalePos({ symbol: "EURUSD", size: 6_340_000, notional: 6_961_003, entry: 1.0976, mark: 1.09795, pnl: 2219 }, 92_949, 100),
    true,
  );
});

test("sanitizeWhale strips poisoned disk-cached positions and recomputes totals", () => {
  const cleaned = sanitizeWhale({
    collateral: 375_525,
    notional: 4_242_974_538,
    pnl: 0,
    positions: [
      { symbol: "BTC", size: -52821, notional: 3_879_015_777, entry: 73437, mark: null, pnl: null },
      { symbol: "ETH", size: -191081, notional: 332_461_831, entry: 1739.9, mark: null, pnl: null },
      { symbol: "SOL", size: -1000, notional: 75_000, entry: 75, mark: 74, pnl: 1000 },
    ],
  });
  assert.equal(cleaned.positions.length, 1);
  assert.equal(cleaned.positions[0].symbol, "SOL");
  assert.equal(cleaned.notional, 75_000);
  assert.equal(cleaned.pnl, 1000);
});
