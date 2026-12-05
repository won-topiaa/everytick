import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { dailyLimit, takeDaily } from "./budget.ts";

test("Ask daily budget defaults to 3000 and never treats zero or invalid config as unlimited", () => {
  assert.equal(dailyLimit(undefined), 3000);
  for (const value of ["0", "-1", "bad", "", "Infinity", "1.5"]) assert.equal(dailyLimit(value), 0);
});
test("Ask reservations persist across connections, stop exactly at the cap and reset on UTC day", () => {
  const dir = mkdtempSync(join(tmpdir(), "et-ask-budget-"));
  try {
    const file = join(dir, "usage.sqlite"), day = new Date("2026-12-05T23:59:59Z");
    assert.equal(takeDaily(day, 0, file), false);
    assert.equal(takeDaily(day, 2, file), true);
    assert.equal(takeDaily(day, 2, file), true);
    assert.equal(takeDaily(day, 2, file), false);
    assert.equal(takeDaily(new Date("2026-12-06T00:00:00Z"), 2, file), true);
  } finally { rmSync(dir, { recursive: true }); }
});
