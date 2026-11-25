import { test } from "node:test";
import assert from "node:assert/strict";
import { alphaRefuse, passOk, passToken, passValue } from "./alphapass.ts";

const K = "k".repeat(40);
test("a tester's pass is signed and checks out; anything else does not", () => {
  const v = passValue("abcDEF_123-xyzabcdefghij", true, K);
  assert.equal(passToken(v), "abcDEF_123-xyzabcdefghij");
  assert.ok(passOk(v, K));
  assert.equal(passOk(v, "z".repeat(40)), false);
  assert.equal(passOk(v.slice(0, -1) + (v.endsWith("A") ? "B" : "A"), K), false);
  // someone waiting in line keeps a plain token: no pass
  const w = passValue("abcDEF_123-xyzabcdefghij", false, K);
  assert.equal(w, "abcDEF_123-xyzabcdefghij");
  assert.equal(passOk(w, K), false);
  assert.equal(passOk("", K), false);
  assert.equal(passOk(v, ""), false);
});

test("an explicitly enabled alpha gate stays closed without a usable signing key", () => {
  const gate = process.env.ALPHA_GATE, secret = process.env.ALPHA_SECRET;
  try {
    process.env.ALPHA_GATE = "1"; process.env.ALPHA_SECRET = "short";
    assert.equal(alphaRefuse(new Request("https://example.org"))?.status, 503);
    assert.equal(passValue("test-token", true, "short"), "test-token");
    process.env.ALPHA_GATE = "0";
    assert.equal(alphaRefuse(new Request("https://example.org")), null);
  } finally {
    if (gate === undefined) delete process.env.ALPHA_GATE; else process.env.ALPHA_GATE = gate;
    if (secret === undefined) delete process.env.ALPHA_SECRET; else process.env.ALPHA_SECRET = secret;
  }
});
