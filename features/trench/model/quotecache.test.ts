import { test } from "node:test";
import assert from "node:assert/strict";
import { clearQuoteCacheForTest, prefetchSwapQuote, takeWarmQuote, ticketQuoteExpiry } from "./quotecache.ts";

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

test("the ticket accepts only the sealed quote for its pair, gross input and preset", () => {
  const opts = { inputMint: "USDC", outputMint: "NVDAx", atoms: "50000000", slippageBps: 1500 };
  const quote = { inputMint: "USDC", outputMint: "NVDAx", requested: "50000000", inAmount: "49950000",
    fee: { side: "buy" as const, atoms: 50000, mint: "USDC" as const, lamports: 0, bps: 10 },
    outAmount: "100000000", otherAmountThreshold: "85000000", slippageBps: 1500, priceImpactPct: "0",
    routePlan: [{ swapInfo: { label: "Fixture", inputMint: opts.inputMint, outputMint: opts.outputMint } }],
    seal: "fixture", sealedAt: 100000 };
  assert.equal(ticketQuoteExpiry(quote, opts, 105000), 130000);
  for (const change of [{ inputMint: "NVDAx" }, { outputMint: "USDC" }, { requested: "1" },
    { inAmount: "49999999" }, { slippageBps: 150 }, { outAmount: "0" }, { otherAmountThreshold: "0" }, { seal: "" }, { routePlan: [] }]) {
    assert.throws(() => ticketQuoteExpiry({ ...quote, ...change }, opts, 105000));
  }
  assert.throws(() => ticketQuoteExpiry(quote, opts, 130000), /expired/i);
});
