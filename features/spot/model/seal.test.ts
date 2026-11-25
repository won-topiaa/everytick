import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSeal, sealQuote, stableJson } from "./seal.ts";

const S = "k".repeat(40), NOW = 1_800_000_000_000;
const Q = { inputMint: "So1", outputMint: "Tok", inAmount: "993000000", outAmount: "123456", otherAmountThreshold: "122000", slippageBps: 50, priceImpactPct: "0.001",
  routePlan: [{ swapInfo: { label: "Raydium", inputMint: "So1", outputMint: "Tok" }, percent: 100 }], fee: { bps: 70, lamports: 7_000_000, side: "buy", treasury: "T" }, timeTaken: 0.0123 };

test("canonical JSON sorts keys at every level and keeps array order", () => {
  assert.equal(stableJson({ b: 1, a: { d: [2, { y: 1, x: 0 }], c: null } }), '{"a":{"c":null,"d":[2,{"x":0,"y":1}]},"b":1}');
  assert.equal(stableJson({ a: undefined, b: 1 }), '{"b":1}');
});
test("a sealed quote passes as it came, after a JSON round trip, and with its keys in another order", () => {
  const s = sealQuote(Q, S, NOW);
  assert.deepEqual(checkSeal(s, S, NOW + 1000, 120_000), { ok: true });
  assert.deepEqual(checkSeal(JSON.parse(JSON.stringify(s)), S, NOW, 120_000), { ok: true });
  const reordered = Object.fromEntries(Object.entries(s).reverse());
  assert.deepEqual(checkSeal(reordered, S, NOW, 120_000), { ok: true });
});
test("taking the fee out, shrinking the amount it is worked from, or another secret is refused as changed", () => {
  const s = sealQuote(Q, S, NOW);
  const code = (q: unknown, k = S) => { const r = checkSeal(q, k, NOW, 120_000); return r.ok ? "ok" : r.code; };
  assert.equal(code({ ...s, fee: null }), "changed_quote");
  const { fee: _f, ...noFee } = s; void _f;
  assert.equal(code(noFee), "changed_quote");
  assert.equal(code({ ...s, outAmount: "1" }), "changed_quote");
  assert.equal(code({ ...s, fee: { ...Q.fee, treasury: "ME" } }), "changed_quote");
  assert.equal(code({ ...s, sealedAt: NOW + 5 }), "changed_quote");
  assert.equal(code(s, "z".repeat(40)), "changed_quote");
  assert.equal(code(Q), "unsealed_quote");
  assert.equal(code(null), "unsealed_quote");
});
test("an old quote is refused as stale; resealing a sealed quote replaces its seal", () => {
  const s = sealQuote(Q, S, NOW);
  const r = checkSeal(s, S, NOW + 121_000, 120_000);
  assert.ok(!r.ok && r.code === "stale_quote");
  const again = sealQuote(s, S, NOW + 10);
  assert.deepEqual(checkSeal(again, S, NOW + 20, 120_000), { ok: true });
});
