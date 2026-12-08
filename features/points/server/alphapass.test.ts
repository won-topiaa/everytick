import { test } from "node:test";
import assert from "node:assert/strict";
import { alphaRefuse, gateOn, passOk, passToken, passValue } from "./alphapass.ts";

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

test("judging access needs no invite with a signing key present; only ALPHA_GATE=1 restores tester-only access", () => {
  const gate = process.env.ALPHA_GATE, secret = process.env.ALPHA_SECRET;
  const req = new Request("https://example.org/api/send", { method: "POST" });
  try {
    process.env.ALPHA_SECRET = K;
    delete process.env.ALPHA_GATE;
    assert.equal(gateOn(), false);
    assert.equal(alphaRefuse(req), null);
    for (const value of ["0", "", "true", "unexpected"]) {
      process.env.ALPHA_GATE = value;
      assert.equal(gateOn(), false);
      assert.equal(alphaRefuse(req), null);
    }

    process.env.ALPHA_GATE = "1";
    assert.equal(gateOn(), true);
    const closed = alphaRefuse(req);
    assert.equal(closed?.status, 403);
    assert.equal(closed?.headers.get("cache-control"), "no-store");
    const token = "abcDEF_123-xyzabcdefghij";
    assert.equal(alphaRefuse(new Request(req, { headers: { cookie: `et_alpha=${token}` } }))?.status, 403);
    assert.equal(alphaRefuse(new Request(req, { headers: { cookie: `et_alpha=${passValue(token, true)}` } })), null);

    process.env.ALPHA_GATE = "0";
    assert.equal(alphaRefuse(req), null);
  } finally {
    if (gate === undefined) delete process.env.ALPHA_GATE; else process.env.ALPHA_GATE = gate;
    if (secret === undefined) delete process.env.ALPHA_SECRET; else process.env.ALPHA_SECRET = secret;
  }
});
