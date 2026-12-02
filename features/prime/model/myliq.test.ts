import assert from "node:assert/strict";
import test from "node:test";
import { isMyLiqLine, withMyLiq } from "./myliq.ts";

const lines = [{ id: "spot-avg-entry" }, { id: "prime-entry:k1" }, { id: "prime-liq:k1" }, { id: "draft" }, { id: "prime-liq:j2" }];

test("My liq on: every line drawn; off: one's liquidation lines left out, entry and order lines kept", () => {
  assert.equal(withMyLiq(lines, true), lines);
  assert.deepEqual(withMyLiq(lines, false).map((l) => l.id), ["spot-avg-entry", "prime-entry:k1", "draft"]);
  assert.equal(isMyLiqLine("prime-liq:x"), true);
  assert.equal(isMyLiqLine("prime-entry:x"), false);
});
