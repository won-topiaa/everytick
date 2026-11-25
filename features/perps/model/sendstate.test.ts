import test from "node:test";
import assert from "node:assert/strict";
import { applyStatus, publicRec, reached, succeeded, type SendRec } from "./sendstate.ts";

const fresh = (): SendRec => ({ sig: "s", receivedAt: 1000, status: "pending", sends: 1 });

test("first sighting in a processed block is the landing; confirmation follows", () => {
  const r = fresh();
  assert.equal(applyStatus(r, null, 1100), null);
  assert.equal(reached(r, "landed"), false);
  assert.equal(applyStatus(r, { confirmationStatus: "processed", slot: 7 }, 1480), "landed");
  assert.deepEqual([r.status, r.landedMs, r.slot], ["pending", 480, 7]);
  assert.equal(reached(r, "landed"), true);
  assert.equal(reached(r, "confirmed"), false);
  assert.equal(applyStatus(r, { confirmationStatus: "processed", slot: 7 }, 1600), null, "the same reading changes nothing");
  assert.equal(applyStatus(r, { confirmationStatus: "confirmed", slot: 7 }, 2300), "confirmed");
  assert.deepEqual([r.status, r.landedMs, r.latencyMs], ["confirmed", 480, 1300]);
  assert.equal(applyStatus(r, { confirmationStatus: "finalized", slot: 7 }, 9000), null);
});

test("first seen already confirmed: landed and confirmed in one step", () => {
  const r = fresh();
  assert.equal(applyStatus(r, { confirmationStatus: "confirmed", slot: 3 }, 1900), "confirmed");
  assert.deepEqual([r.landedMs, r.latencyMs], [900, 900]);
});

test("a run that failed is not a success at landing, and not a failure until the cluster confirms it", () => {
  const r = fresh();
  assert.equal(applyStatus(r, { confirmationStatus: "processed", err: { InstructionError: [0, "Custom"] }, slot: 9 }, 1400), "landed");
  assert.equal(r.status, "pending");
  assert.equal(reached(r, "landed"), false, "an order ticket is not told this landed");
  assert.equal(succeeded(publicRec(r), "landed"), false);
  assert.equal(applyStatus(r, { confirmationStatus: "confirmed", err: { InstructionError: [0, "Custom"] }, slot: 9 }, 2100), "failed");
  assert.equal(r.status, "failed");
  assert.equal(reached(r, "landed"), true);
});

test("the block was dropped and the transaction lands again without the error", () => {
  const r = fresh();
  applyStatus(r, { confirmationStatus: "processed", err: "x", slot: 9 }, 1400);
  assert.equal(applyStatus(r, { confirmationStatus: "confirmed", slot: 11 }, 2600), "confirmed");
  assert.deepEqual([r.status, r.err, r.slot, r.landedMs], ["confirmed", undefined, 11, 400]);
});

test("what counts as success on the page", () => {
  assert.equal(succeeded({ status: "pending", landed: true }, "landed"), true);
  assert.equal(succeeded({ status: "pending", landed: true }, "confirmed"), false);
  assert.equal(succeeded({ status: "confirmed", landed: true }, "confirmed"), true);
  assert.equal(succeeded({ status: "pending" }, "landed"), false);      // an older server: no `landed` field
  assert.equal(succeeded({ status: "expired", landed: true }, "landed"), false);
  assert.equal(succeeded(null, "landed"), false);
});
