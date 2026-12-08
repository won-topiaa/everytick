import { test } from "node:test";
import assert from "node:assert/strict";
import { avgOf, bought, formatQty, lotFromRules, position, sold } from "./costbasis.ts";

test("buys average in, a sell leaves the average where it was", () => {
  let l = bought(null, 1, 100);
  l = bought(l, 1, 200);
  assert.equal(avgOf(l), 150);
  const after = sold(l, 0.5)!;
  assert.equal(after.qty, 1.5);
  assert.equal(avgOf(after), 150);
  assert.equal(sold(after, 1.5), null, "all sold: nothing left");
  assert.deepEqual(bought(l, 0, 50), l, "a buy without tokens changes nothing");
  assert.equal(avgOf(null), null);
});

test("measured against the chain's holding: profit on what the book covers", () => {
  const l = bought(null, 0.0001, 5.4298);                 // $5.43 of cbBTC at $54,298
  const p = position(l, 0.0001, 54_266);
  assert.equal(p.avg!.toFixed(2), "54298.00");
  assert.equal(p.covered, 1);
  assert.equal(p.pnlPct!.toFixed(2), "-0.06");
  assert.equal(p.pnlUsd!.toFixed(4), "-0.0032");
  const more = position(l, 0.0004, 54_266);              // three times as much bought elsewhere
  assert.equal(more.covered, 0.25);
  assert.equal(position(l, 0, 54_266).avg, null, "nothing held: no average");
  assert.equal(position(null, 1, 10).avg, null);
  assert.equal(position(l, 0.0001, null).pnlPct, null);
});

test("a book from armed TP/SL rules, cancelled ones left out", () => {
  const rules = [
    { mint: "cb", entryPrice: 54_298.46, entryAmount: 0.0001, status: "armed" },
    { mint: "cb", entryPrice: 50_000, entryAmount: 0.0001, status: "cancelled" },
    { mint: "x", entryPrice: 1, entryAmount: 5, status: "armed" },
  ];
  assert.equal(avgOf(lotFromRules(rules, "cb"))!.toFixed(2), "54298.46");
  assert.equal(lotFromRules(rules, "none"), null);
});

test("amounts are never rounded to 0", () => {
  assert.deepEqual([0.000124, 0.33148, 1.23456, 12.5, 12_345, 2_500_000, 0].map(formatQty), ["0.000124", "0.3315", "1.2346", "12.5", "12.3K", "2.50M", "0"]);
});
