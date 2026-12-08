import { test } from "node:test";
import assert from "node:assert/strict";
import { acquireSseSlot } from "./sse-guard.ts";

test("acquireSseSlot enforces per-IP concurrency cap and idempotent release", () => {
  const r1 = acquireSseSlot("test-b", "1.2.3.4", 2);
  const r2 = acquireSseSlot("test-b", "1.2.3.4", 2);
  const r3 = acquireSseSlot("test-b", "1.2.3.4", 2);
  assert.ok(r1);
  assert.ok(r2);
  assert.equal(r3, null);
  // Idempotent double-release must not underflow
  r1!();
  r1!();
  const r4 = acquireSseSlot("test-b", "1.2.3.4", 2);
  assert.ok(r4);
  r2!();
  r4!();
});
