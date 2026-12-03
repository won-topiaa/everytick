import { test } from "node:test";
import assert from "node:assert/strict";
import { clearQuoteCacheForTest, prefetchSwapQuote, takeWarmQuote } from "./quotecache.ts";

test("prefetchSwapQuote coalesces in-flight calls and takeWarmQuote returns 0ms cached quote", async () => {
  clearQuoteCacheForTest();
  let calls = 0;
  const fakeFetch = (async () => {
    calls += 1;
    return {
      ok: true,
      json: async () => ({ inputMint: "A", outputMint: "B", inAmount: "100", outAmount: "500", priceImpactPct: "0.01", slippageBps: 150, requested: "100", otherAmountThreshold: "490", routePlan: [] }),
    } as unknown as Response;
  }) as typeof fetch;

  const opts = { inputMint: "A", outputMint: "B", atoms: 100, slippageBps: 150 };
  const p1 = prefetchSwapQuote(opts, fakeFetch);
  const p2 = prefetchSwapQuote(opts, fakeFetch);
  const [q1, q2] = await Promise.all([p1, p2]);
  assert.equal(calls, 1);
  assert.equal(q1?.outAmount, "500");
  assert.equal(q2?.outAmount, "500");

  const warm = await takeWarmQuote(opts);
  assert.equal(warm?.outAmount, "500");
  assert.equal(calls, 1);

  const miss = await takeWarmQuote({ ...opts, atoms: 999 });
  assert.equal(miss, null);
});
