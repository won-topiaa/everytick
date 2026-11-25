import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

process.env.POINTS_DB = join(mkdtempSync(join(tmpdir(), "everytick-points-")), "points.sqlite");

test("a referral binds once and cannot point at yourself", async () => {
  const { bindReferral, claimCode, ensureWallet } = await import("./db.ts");
  const referrer = "Referrer1111111111111111111111111111111111";
  const trader = "Trader111111111111111111111111111111111111";
  ensureWallet(referrer);
  ensureWallet(trader);
  const code = claimCode(referrer, "desk");
  assert.equal(code.ok, true);
  assert.equal(bindReferral(trader, "desk").ok, true);
  assert.equal(bindReferral(trader, "desk").reason, "already");
  assert.equal(bindReferral(referrer, "desk").reason, "self");
  assert.equal(claimCode(referrer, "other").code, "desk");
});
