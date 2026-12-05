import { test } from "node:test";
import assert from "node:assert/strict";
import { affordable, cost, MAX_TOKENS, RESERVE_USD, safeUrl, SEARCH_TOKENS } from "./cost.ts";

test("Ask cost: every usage field and each search are priced; an unfinished stream pays the full output cap", () => {
  const u = { input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000, cache_read_input_tokens: 1_000_000, output_tokens: 1_000_000, web_search_requests: 2, complete: true };
  // over 100k prompt tokens: the long-prompt rates
  assert.ok(Math.abs(cost("claude-haiku-5-5", u) - (0.50 + 0.625 + 0.05 + 2.50 + 0.02)) < 1e-9);
  assert.ok(Math.abs(cost("claude-haiku-5-5", { input_tokens: 10_000, output_tokens: 100, complete: true }) - 0.00105) < 1e-9);
  assert.ok(Math.abs(cost("claude-haiku-5-5", { input_tokens: 10_000, output_tokens: 100 }) - (0.001 + MAX_TOKENS * 0.5e-6)) < 1e-9);
  assert.ok(cost("some-other-model", { input_tokens: 10_000, complete: true }) > cost("claude-haiku-5-5", { input_tokens: 10_000, complete: true }) * 10);
});

test("Ask cost: a search fits the per-question reserve, and a day of reserves fits the month", () => {
  assert.equal(affordable("claude-haiku-5-5", 0, 8_000, true), true);
  assert.equal(affordable("claude-haiku-5-5", 0.02, 8_000, true), false);
  assert.equal(affordable("unknown", 0, 8_000 + SEARCH_TOKENS, true), false);
  assert.ok(RESERVE_USD * 1000 <= 30);
});

test("Ask sources: https only, no user names or passwords", () => {
  assert.equal(safeUrl("https://www.reuters.com/x"), true);
  for (const u of ["http://a.com", "javascript:alert(1)", "https://user:pw@a.com/", "https://u@a.com", "", null, 5]) assert.equal(safeUrl(u), false);
});
