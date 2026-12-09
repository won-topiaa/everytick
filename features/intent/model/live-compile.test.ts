import test from "node:test";
import assert from "node:assert/strict";
import { compileUniversalIntent, type CompileContext } from "./universal-compiler.ts";
import { readLiveCompile } from "./live-compile.ts";

const ctx: CompileContext = { markets: [{ symbol: "ETH", mark: 3000 }], predictEvents: [], multiplyPools: [], lendPools: [] };
const text = "ETH 5x long $300";
test("a live response must match this prompt and contain an executable plan, not just tokens", () => {
  const plan = compileUniversalIntent(text, ctx);
  assert.equal(readLiveCompile(plan, text), plan);
  for (const bad of [null, { tokens: [] }, { ...plan, execution: {} }, { ...plan, rawInput: "an earlier request" },
    { ...plan, execution: { ...plan.execution, route: "unknown" } }, { ...plan, tokens: [{ type: "asset", symbol: "ETH", price: null }] }]) {
    assert.throws(() => readLiveCompile(bad, text));
  }
});

test("missing live inputs cannot promote a compiler fallback, including one leg of a pipeline", () => {
  const empty = { ...ctx, markets: [] };
  for (const raw of ["ETH 5x long $300", "buy SOL $50 then stake JitoSOL"]) {
    assert.throws(() => readLiveCompile(compileUniversalIntent(raw, empty), raw, empty));
  }
  const onlySol = { ...ctx, markets: [{ symbol: "SOL", mark: 125 }] };
  assert.throws(() => readLiveCompile(compileUniversalIntent(text, onlySol), text, onlySol), "cannot replace missing ETH with SOL");
  const sell = compileUniversalIntent("sell SOL $50 spot, no leverage", onlySol);
  assert.throws(() => readLiveCompile({ ...sell, execution: { ...sell.execution, spotPriceUsd: 2 } }, sell.rawInput), "must size at the displayed price");
});
