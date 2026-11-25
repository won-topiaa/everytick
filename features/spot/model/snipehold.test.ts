import test from "node:test";
import assert from "node:assert/strict";
import { confirmsRisk, heldRows, snipeAmount } from "./snipehold.ts";

const t = (mint: string, mcap = 1) => ({ mint, mcap });

test("held rows stay where they were, with their newest figures; arrivals wait and are counted", () => {
  const held = [t("a", 10), t("b", 20), t("c", 30)];
  // two new pairs arrived on top, b's cap moved, c dropped off the list
  const fresh = [t("n1"), t("n2"), t("a", 10), t("b", 25)];
  const h = heldRows(held, fresh);
  assert.deepEqual(h.rows.map((r) => r.mint), ["a", "b", "c"]);
  assert.equal(h.rows[1].mcap, 25, "figures keep updating");
  assert.equal(h.rows[2].mcap, 30, "a row that dropped out stays as it last was: it must not vanish under a finger");
  assert.equal(h.waiting, 2);
  assert.deepEqual(heldRows(held, held), { rows: held, waiting: 0 });
  assert.deepEqual(heldRows([], fresh).waiting, 4);
});

test("the amount a tap buys with is one of the offered ones", () => {
  assert.equal(snipeAmount("0.5"), 0.5);
  assert.equal(snipeAmount("3"), 0.25);
  assert.equal(snipeAmount(null), 0.25);
  assert.equal(snipeAmount("abc"), 0.25);
});

test("a high-risk token takes two taps within three seconds", () => {
  assert.equal(confirmsRisk(20, null, 1000), true);
  assert.equal(confirmsRisk(59, null, 1000), true);
  assert.equal(confirmsRisk(60, null, 1000), false, "the first tap asks");
  assert.equal(confirmsRisk(85, 1000, 2500), true, "the second buys");
  assert.equal(confirmsRisk(85, 1000, 4500), false, "too late: it asks again");
});
