import test from "node:test";
import assert from "node:assert/strict";
import { isMint, priceDp, shortMint, spotLabel, spotTabId } from "./spot.ts";

const A = "Pren1FvFX6J3E4kXhJuCiAD5aDmGEb7qJRncwA8Lkhw";
test("only a mint address can become a tab", () => {
  assert.equal(isMint(A), true);
  assert.equal(isMint("So11111111111111111111111111111111111111112"), true);
  for (const bad of ["", "SOL", "gmx:XAU", A + "!", A.replace("P", "0"), "a".repeat(31), "a".repeat(45), null, undefined, 42, { mint: A }]) assert.equal(isMint(bad), false, String(bad));
});
test("two addresses that differ only by case stay two tabs", () => {
  assert.notEqual(spotTabId(A), spotTabId(A.toLowerCase()));
  assert.equal(spotTabId(A), "spot-" + A);
});
test("the label is the symbol when there is one, the short address otherwise", () => {
  assert.equal(spotLabel("ANTHROPIC", A), "ANTHROPIC");
  assert.equal(spotLabel("  ", A), "Pren…Lkhw");
  assert.equal(spotLabel("?", A), "Pren…Lkhw");
  assert.equal(spotLabel(null, A), shortMint(A));
  assert.equal(spotLabel("AVERYLONGSYMBOLNAME", A), "AVERYLONGSY…");
});
test("prices keep enough decimals to move", () => {
  assert.deepEqual([104000, 88.49, 0.21, 0.0042, 0.000003].map(priceDp), [1, 2, 4, 6, 9]);
});
