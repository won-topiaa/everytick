import test from "node:test";
import assert from "node:assert/strict";
import { internalRequest, opsKeyHeader } from "./internal.ts";

const req = (headers: Record<string, string>) => new Request("http://127.0.0.1:3110/api/health", { headers });
const KEY = "k".repeat(32);

test("loopback requests are internal, visitors forwarded by nginx are not", () => {
  delete process.env.OPS_KEY; delete process.env.ALPHA_SECRET;
  assert.equal(internalRequest(req({})), true);
  assert.equal(internalRequest(req({ "x-forwarded-for": "127.0.0.1" })), true);
  assert.equal(internalRequest(req({ "x-forwarded-for": "::ffff:127.0.0.1" })), true);
  assert.equal(internalRequest(req({ "x-forwarded-for": "203.0.113.9" })), false);
  assert.equal(internalRequest(req({ "x-forwarded-for": "203.0.113.9", "x-ops-key": "" })), false);
  assert.deepEqual(opsKeyHeader(), {});
});

test("a remote request needs the full operator key", () => {
  process.env.OPS_KEY = KEY;
  try {
    assert.equal(internalRequest(req({ "x-forwarded-for": "203.0.113.9", "x-ops-key": KEY })), true);
    assert.equal(internalRequest(req({ "x-forwarded-for": "203.0.113.9", "x-ops-key": KEY.slice(1) })), false);
    assert.deepEqual(opsKeyHeader(), { "x-ops-key": KEY });
    process.env.OPS_KEY = "short";
    assert.equal(internalRequest(req({ "x-forwarded-for": "203.0.113.9", "x-ops-key": "short" })), false);
  } finally { delete process.env.OPS_KEY; }
});
