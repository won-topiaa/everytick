import test from "node:test";
import assert from "node:assert/strict";
import { computeUnifiedDollar, planDollarFunding, stableQuoteRequest, USDC_MINT, USDG_MINT } from "./usdg.ts";
import { requestSwapQuote } from "../../spot/swapclient.ts";

test("stable swaps use exact six-decimal input and the quote route's wallet/deposit contract", async t => {
  let mismatch = false;
  const urls: URL[] = [];
  t.mock.method(globalThis, "fetch", async (path: string) => {
    const url = new URL(path, "http://fixture"), p = url.searchParams;
    urls.push(url);
    return Response.json({ inputMint: p.get("in"), outputMint: p.get("out"), requested: mismatch ? "1" : p.get("amount"),
      slippageBps: Number(p.get("slippageBps")), outAmount: "12290000" });
  });
  for (const [from, to, deposit] of [[USDC_MINT, USDG_MINT, undefined], [USDG_MINT, USDC_MINT, undefined],
    [USDG_MINT, USDC_MINT, "phoenix"]] as const) {
    await requestSwapQuote(stableQuoteRequest(from, to, 12.34, deposit));
    const url = urls.pop()!;
    assert.equal(url.pathname, "/api/swap/quote");
    assert.deepEqual(Object.fromEntries(url.searchParams), { in: from, out: to, amount: "12340000", slippageBps: "30", ...(deposit ? { deposit } : {}) });
  }
  mismatch = true;
  await assert.rejects(requestSwapQuote(stableQuoteRequest(USDG_MINT, USDC_MINT, 12.34)), /does not match/);
});

test("computeUnifiedDollar combines wallet USDC, wallet USDG, and free Phoenix margin into one $ balance", () => {
  const b = computeUnifiedDollar({ walletUsdc: 20, walletUsdg: 100, freeMarginUsdc: 55 });
  assert.equal(b.walletDollarUsd, 120);
  assert.equal(b.totalUsd, 175);
});

test("planDollarFunding converts only exact needed USDG ($30 of $100) and keeps remaining $70 USDG parked", () => {
  const plan = planDollarFunding({ neededUsd: 30, walletUsdc: 0, walletUsdg: 100, freeMarginUsdc: 0 });
  assert.equal(plan.ok, true);
  assert.equal(plan.useWalletUsdc, 0);
  assert.equal(plan.convertUsdg, 30.01);
  assert.equal(plan.pullMarginUsdc, 0);
  assert.equal(Number(plan.remainingUsdg.toFixed(2)), 69.99);
});

test("planDollarFunding spends wallet USDC first, then exact USDG deficit, then free Phoenix margin", () => {
  const p1 = planDollarFunding({ neededUsd: 40, walletUsdc: 50, walletUsdg: 100, freeMarginUsdc: 200 });
  assert.equal(p1.ok, true);
  assert.equal(p1.convertUsdg, 0);
  assert.equal(p1.pullMarginUsdc, 0);
  assert.equal(p1.remainingUsdg, 100);

  const p2 = planDollarFunding({ neededUsd: 150, walletUsdc: 20, walletUsdg: 80, freeMarginUsdc: 100 });
  assert.equal(p2.ok, true);
  assert.equal(p2.useWalletUsdc, 20);
  assert.equal(p2.convertUsdg, 80);
  assert.equal(p2.remainingUsdg, 0);
  assert.equal(p2.pullMarginUsdc, 50.01);

  const p3 = planDollarFunding({ neededUsd: 250, walletUsdc: 20, walletUsdg: 80, freeMarginUsdc: 100 });
  assert.equal(p3.ok, false);
  assert.equal(p3.shortfall, 50);
});
