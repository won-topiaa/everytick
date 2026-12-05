import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { begin, limitsFrom, limitsOn, settle, status, MAX_RUNNING } from "./budget.ts";
import { RESERVE_USD } from "./cost.ts";

const withFile = (fn: (file: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "et-ask-budget-"));
  try { fn(join(dir, "usage.sqlite")); } finally { rmSync(dir, { recursive: true }); }
};
const A = "WalletA111111111111111111111111111111111111", B = "WalletB111111111111111111111111111111111111";

test("Ask limits: unset or invalid server shares turn Ask off; per wallet defaults to 10", () => {
  assert.deepEqual(limitsFrom({}), { perWallet: 10, daily: 0, monthlyUsd: 0 });
  assert.equal(limitsOn(limitsFrom({})), false);
  for (const v of ["-1", "bad", "", "Infinity", "1.5"]) assert.equal(limitsFrom({ EVERYTICK_ASK_DAILY: v, EVERYTICK_ASK_MONTHLY_USD: "30" }).daily, 0);
  assert.equal(limitsFrom({ EVERYTICK_ASK_MONTHLY_USD: "NaN" }).monthlyUsd, 0);
  assert.equal(limitsOn(limitsFrom({ EVERYTICK_ASK_DAILY: "1000", EVERYTICK_ASK_MONTHLY_USD: "30" })), true);
});

test("Ask: ten questions per wallet per UTC day, kept on disk, and a free failure is given back", () => withFile((file) => {
  const lim = { perWallet: 10, daily: 1000, monthlyUsd: 30 }, now = new Date("2026-12-05T23:59:00Z");
  for (let i = 0; i < 10; i++) {
    const r = begin(A, now, lim, file);
    assert.ok(r.ok);
    assert.equal(r.left, 9 - i);
    settle(r, A, i === 9 ? 0 : 0.001, now, file);
  }
  // the last one cost nothing, so it came back
  assert.equal(status(A, now, lim, file).left, 1);
  const r = begin(A, now, lim, file); assert.ok(r.ok); settle(r, A, 0.001, now, file);
  assert.deepEqual(begin(A, now, lim, file), { ok: false, why: "wallet", left: 0 });
  assert.ok(begin(B, now, lim, file).ok);
  assert.ok(begin(A, new Date("2026-12-06T00:00:00Z"), lim, file).ok);
}));

test("Ask: the server's daily share stops every wallet", () => withFile((file) => {
  const lim = { perWallet: 10, daily: 2, monthlyUsd: 30 }, now = new Date("2026-12-05T12:00:00Z");
  for (const w of [A, B]) { const r = begin(w, now, lim, file); assert.ok(r.ok); settle(r, w, 0.001, now, file); }
  assert.equal(begin("C".repeat(43), now, lim, file).ok, false);
  assert.equal(status(null, now, lim, file).closed, "day");
}));

test("Ask: the month's spending, with running questions held, never passes the cap and reopens next month", () => withFile((file) => {
  const lim = { perWallet: 1000, daily: 1000, monthlyUsd: RESERVE_USD * 3 }, now = new Date("2026-12-31T23:00:00Z");
  const holds = [begin(A, now, lim, file), begin(A, now, lim, file), begin(A, now, lim, file)];
  assert.ok(holds.every((h) => h.ok));
  assert.equal((begin(A, now, lim, file) as { why: string }).why, "month");
  for (const h of holds) settle(h as { hold: number; day: string }, A, RESERVE_USD * 0.9, now, file);
  assert.equal(status(A, now, lim, file).closed, "month");
  assert.equal(status(A, new Date("2027-01-01T00:00:00Z"), lim, file).closed, null);
}));

test("Ask: at most MAX_RUNNING questions run at once on a server", () => withFile((file) => {
  const lim = { perWallet: 100, daily: 100, monthlyUsd: 30 }, now = new Date("2026-12-05T12:00:00Z");
  for (let i = 0; i < MAX_RUNNING; i++) assert.ok(begin(A, now, lim, file).ok);
  assert.equal((begin(B, now, lim, file) as { why: string }).why, "busy");
  // holds of a crashed process lapse
  assert.ok(begin(B, new Date(now.getTime() + 11 * 60_000), lim, file).ok);
}));
