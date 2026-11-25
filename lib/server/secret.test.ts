import test from "node:test";
import assert from "node:assert/strict";
import { matchesSecret } from "./secret.ts";

test("operator keys compare bytes and reject missing or differently encoded values", () => {
  assert.equal(matchesSecret("admin-test", "admin-test"), true);
  assert.equal(matchesSecret("é", "x"), false);
  assert.equal(matchesSecret("x", "y"), false);
  assert.equal(matchesSecret(null, ""), false);
});
