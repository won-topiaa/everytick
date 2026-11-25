import { test } from "node:test";
import assert from "node:assert/strict";
import { retainedBps, solCollateralUsd } from "./solcollateral.ts";

const M = { minBps: 2000, maxBps: 5000, maxGlobal: String(50_000n * 1_000_000_000n) };

test("a small balance keeps all but the minimum discount; the discount grows with the trader's own balance", () => {
  assert.equal(retainedBps(200_000_000n, M), 8000);                         // 0.2 SOL: 20% off
  assert.equal(retainedBps(25_000n * 1_000_000_000n, M), 6500);             // half the cap: 20% + 15%
  assert.equal(retainedBps(80_000n * 1_000_000_000n, M), 5000);             // past the cap: the maximum
});

test("the owner's 0.2 SOL at $72.82 counts for about $11.65", () => {
  const usd = solCollateralUsd(200_000_000n, 72.82, M)!;
  assert.ok(Math.abs(usd - 11.6512) < 1e-9, String(usd));
  assert.equal(solCollateralUsd(0n, 72.82, M), 0);
  assert.equal(solCollateralUsd(200_000_000n, null, M), null);
  assert.equal(solCollateralUsd(200_000_000n, 72.82, null), null);
  assert.equal(solCollateralUsd(1n, 72.82, { ...M, maxGlobal: "0" }), null);
});
