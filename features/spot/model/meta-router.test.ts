import assert from "node:assert/strict";
import test from "node:test";
import { normalizeDFlowQuote, pickBestQuote, type NormalizedSwapQuote } from "./meta-router.ts";

test("normalizeDFlowQuote maps DFlow flat legs into RouteLeg[] and retains _dflow", () => {
  const q = normalizeDFlowQuote({
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    inAmount: "1000000000",
    outAmount: "3311419013254",
    minOutAmount: "3278304823121",
    slippageBps: 100,
    priceImpactPct: "0.00022",
    routePlan: [{ venue: "Whirlpools", marketKey: "5zpy", inputMint: "So1", outputMint: "Dez", inAmount: "1000", outAmount: "3311" }],
  });
  assert.ok(q);
  assert.equal(q.aggregator, "dflow");
  assert.equal(q.routePlan[0].swapInfo.label, "Whirlpools");
  assert.equal(q.otherAmountThreshold, "3278304823121");
  assert.ok(q._dflow);
});

test("pickBestQuote selects strictly higher output and calculates exact savedBps vs runner-up", () => {
  const jup: NormalizedSwapQuote = {
    inputMint: "USDC",
    outputMint: "NVDAx",
    inAmount: "500000000",
    outAmount: "330339160",
    otherAmountThreshold: "327000000",
    slippageBps: 100,
    priceImpactPct: "0.0006",
    routePlan: [{ percent: 100, swapInfo: { ammKey: "a", label: "Raydium", inputMint: "USDC", outputMint: "NVDAx" } }],
  };
  const df = normalizeDFlowQuote({
    inputMint: "USDC",
    outputMint: "NVDAx",
    inAmount: "500000000",
    outAmount: "330458350",
    otherAmountThreshold: "327100000",
    slippageBps: 100,
    priceImpactPct: "0",
    routePlan: [{ venue: "DFlow JIT", marketKey: "b", inputMint: "USDC", outputMint: "NVDAx" }],
  })!;
  const best = pickBestQuote({ jupiter: jup, dflow: df }, 42);
  assert.ok(best);
  assert.equal(best.aggregator, "dflow");
  assert.equal(best.outAmount, "330458350");
  assert.equal(best.meta.savedBps, 3.6);
  assert.deepEqual(best.meta.venues, ["DFlow JIT"]);
});

test("pickBestQuote falls back cleanly to Jupiter when DFlow is unavailable", () => {
  const jup: NormalizedSwapQuote = {
    inputMint: "SOL",
    outputMint: "PQC",
    inAmount: "100",
    outAmount: "5000",
    otherAmountThreshold: "4900",
    slippageBps: 100,
    priceImpactPct: "0.01",
    routePlan: [],
  };
  const best = pickBestQuote({ jupiter: jup, dflow: null }, 15);
  assert.ok(best);
  assert.equal(best.aggregator, "jupiter");
  assert.equal(best.meta.savedBps, 0);
});
