import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db, issueNonce, takeNonce, resetDbForTests } from "./db.ts";
import { readCookie, sessionCookie } from "./http.ts";

test("a wallet challenge binds address and time and is consumed once", () => {
  const dir = mkdtempSync(join(tmpdir(), "et-login-"));
  const prior = process.env.POINTS_DB; process.env.POINTS_DB = join(dir, "db");
  try {
    const now = Date.now();
    const { nonce, issuedAt } = issueNonce("wallet A", now);
    assert.equal(takeNonce("wallet B", nonce, issuedAt, now), false);
    assert.equal(takeNonce("wallet A", nonce, new Date(now + 1).toISOString(), now), false);
    assert.equal(takeNonce("wallet A", nonce, issuedAt, now), true);
    assert.equal(takeNonce("wallet A", nonce, issuedAt, now), false);
    const expiring = issueNonce("wallet A", now);
    assert.equal(takeNonce("wallet A", expiring.nonce, expiring.issuedAt, now + 301_000), false);
    const legacy = "1".repeat(32);
    db().prepare("INSERT INTO nonces VALUES (?, ?)").run(legacy, Math.floor(now / 1000) + 30);
    assert.equal(takeNonce("wallet A", legacy, issuedAt, now), true);
    assert.equal(takeNonce("wallet A", legacy, issuedAt, now), false);
  } finally {
    db().close(); resetDbForTests();
    if (prior === undefined) delete process.env.POINTS_DB; else process.env.POINTS_DB = prior;
    rmSync(dir, {recursive:true, force:true});
  }
});

test("production session cookies require TLS and malformed cookies fail closed", () => {
  const old = process.env.NODE_ENV;
  try {
    Object.assign(process.env, {NODE_ENV:"production"});
    assert.match(sessionCookie("example"), /; Secure;/);
    assert.match(sessionCookie("example"), /; HttpOnly;/);
    assert.equal(readCookie(new Request("https://example.org", { headers: { cookie: "et_session=%" } }), "et_session"), "");
  } finally {
    if (old === undefined) Reflect.deleteProperty(process.env, "NODE_ENV"); else Object.assign(process.env, {NODE_ENV:old});
  }
});
