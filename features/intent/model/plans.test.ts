import { test } from "node:test";
import assert from "node:assert/strict";
import { addPlan, boardName, dropPlan, readPlans, undoLegs, type SavedPlan } from "./plans.ts";

const intent = { exposure: { asset: "SOL", side: "long" as const, leverage: 2 }, budget: { amount: 1000, pay: "USDC" as const }, limits: { noLiquidation: true } };
const plan: SavedPlan = { id: "p1", at: 1, words: "SOL, long, 2×, no liquidation, 1000 USDC", intent, title: "xSOL with SOL", budgetUsd: 1000, xsolId: "XSOL",
  legs: [{ kind: "xsol", usd: 454.55 }, { kind: "swap", to: "SOL", usd: 545.45 }] };

test("plans are kept newest first, at most twenty, and a broken store reads as none", () => {
  let raw = addPlan(null, plan);
  raw = addPlan(raw, { ...plan, id: "p2" });
  assert.deepEqual(readPlans(raw).map((p) => p.id), ["p2", "p1"]);
  assert.deepEqual(readPlans(dropPlan(raw, "p2")).map((p) => p.id), ["p1"]);
  assert.deepEqual(readPlans("{oops"), []);
});

test("a board is named after its intent", () => {
  assert.equal(boardName(intent), "SOL 2× · no liq");
  assert.equal(boardName({ ...intent, exposure: { asset: "USD", side: "long", leverage: 1 }, limits: { minYieldPct: 8 } }), "Dollars ≥ 8%");
  assert.equal(boardName({ ...intent, exposure: { asset: "SOL", side: "neutral", leverage: 1 }, limits: {} }), "SOL neutral · funding");
});

test("undo takes out what was put in, never more than is there, and says what it leaves", () => {
  const u = undoLegs(plan, { XSOL: 300 }, "XSOL");
  assert.deepEqual(u.legs, [{ kind: "earn", id: "undo0", lend: { kind: "hylo", id: "XSOL", action: "withdraw", amount: 300 }, what: "Sell $300 of xSOL for USDC" }]);
  assert.match(u.left[0], /SOL bought stays/);
  assert.deepEqual(undoLegs(plan, {}, "XSOL").legs, []);
});
