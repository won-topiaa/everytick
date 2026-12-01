import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DIRECT_PUMP_ALLOWLIST,
  PUMP_PROGRAM_ID,
  PUMPSWAP_PROGRAM_ID,
  applySlippageDown,
  computeDirectFeeLamports,
  splitDirectBuyLamports,
} from "./directpump.ts";

describe("directpump math & allowlist", () => {
  it("applies slippage floor deterministically with clamping", () => {
    assert.equal(applySlippageDown(1_000_000n, 150), 985_000n);
    assert.equal(applySlippageDown(1_000_000n, 0), 999_000n); // clamped to 10 bps
    assert.equal(applySlippageDown(1_000_000n, 9000), 750_000n); // clamped to 2500 bps
    assert.equal(applySlippageDown(0n, 150), 0n);
  });

  it("computes Everytick SOL fee and ignores dust below 10_000 lamports", () => {
    assert.equal(computeDirectFeeLamports(1_000_000_000n, 70), 7_000_000n);
    assert.equal(computeDirectFeeLamports(100_000n, 70), 0n); // 700 lamports < 10_000 dust
    assert.equal(computeDirectFeeLamports(1_000_000_000n, 0), 0n);
  });

  it("splits buy gross lamports cleanly into net + fee", () => {
    const { netLamports, feeLamports } = splitDirectBuyLamports(500_000_000n, 70);
    assert.equal(feeLamports, 3_500_000n);
    assert.equal(netLamports, 496_500_000n);
    assert.equal(netLamports + feeLamports, 500_000_000n);
  });

  it("allows only Pump, PumpSwap, Token/2022, ATA, System, and ComputeBudget programs", () => {
    assert.equal(DIRECT_PUMP_ALLOWLIST.has(PUMP_PROGRAM_ID), true);
    assert.equal(DIRECT_PUMP_ALLOWLIST.has(PUMPSWAP_PROGRAM_ID), true);
    assert.equal(DIRECT_PUMP_ALLOWLIST.has("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"), false);
  });
});
