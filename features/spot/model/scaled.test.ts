import { test } from "node:test";
import assert from "node:assert/strict";
import { rawOf, uiMultiplier, uiOf } from "./scaled.ts";

// NVDAx on 17 Nov 2026: raw 6431526343853 (8 decimals) showed as 64424.67635895
const ext = [{ extension: "scaledUiAmountConfig", state: { multiplier: "1.0009180758490996", newMultiplier: "1.001701196801074", newMultiplierEffectiveTimestamp: 1789000200 } }];

test("the multiplier in force: the new one once its time has come", () => {
  assert.equal(uiMultiplier(ext, 1789000199), 1.0009180758490996);
  assert.equal(uiMultiplier(ext, 1789000200), 1.001701196801074);
  assert.equal(uiMultiplier([], 1), 1); assert.equal(uiMultiplier(undefined), 1);
});

test("all of a scaled share, shown → raw, never asks for more than is held", () => {
  const m = uiMultiplier(ext, 1794900000);
  const shown = uiOf(6431526343853n, 8, m);
  assert.ok(Math.abs(shown - 64424.67635895) < 1e-6, String(shown));
  assert.ok(rawOf(shown, 8, m) <= 6431526343853n);
  assert.ok(6431526343853n - rawOf(shown, 8, m) < 2n);
  // by the decimals alone it would have asked for 0.17% more than held
  assert.ok(rawOf(shown, 8) > 6431526343853n);
});
