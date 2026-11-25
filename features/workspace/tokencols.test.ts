import { test } from "node:test";
import assert from "node:assert/strict";
import { TOKEN_COLS, passesRisk, riskPass, tokenCol } from "./tokencols.ts";

test("six lists, each named once; a block from before the choice still shows New", () => {
  assert.deepEqual(TOKEN_COLS.map((c) => c.key), ["traded", "trending", "verified", "fresh", "stretch", "migrated"]);
  assert.equal(new Set(TOKEN_COLS.map((c) => c.label)).size, 6);
  assert.equal(tokenCol(undefined).key, "fresh"); assert.equal(tokenCol("nonsense").key, "fresh"); assert.equal(tokenCol("constructor").key, "fresh");
  assert.equal(tokenCol("traded").source, "trending"); assert.equal(tokenCol("migrated").age, "graduatedAt");
});
test("a launch is judged over minutes and counted from a moment; a traded token over a day, with its volume", () => {
  for (const c of TOKEN_COLS) { assert.equal(c.source === "pulse", c.change === "change5m", c.key); assert.equal(c.source === "pulse", c.age !== null, c.key); assert.equal(c.volume, c.source === "trending", c.key); }
});
test("the risk filter: clean is under 30, no high risk is under 60, a token not scored yet passes only when nothing is asked", () => {
  assert.equal(passesRisk(29, "clean"), true); assert.equal(passesRisk(30, "clean"), false);
  assert.equal(passesRisk(59, "caution"), true); assert.equal(passesRisk(60, "caution"), false);
  assert.equal(passesRisk(null, "all"), true); assert.equal(passesRisk(null, "clean"), false); assert.equal(passesRisk(99, "all"), true);
  assert.equal(riskPass("clean"), "clean"); assert.equal(riskPass("nonsense"), "all"); assert.equal(riskPass(undefined), "all");
});
