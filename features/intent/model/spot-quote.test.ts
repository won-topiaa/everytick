import test from "node:test";
import assert from "node:assert/strict";
import { compileUniversalIntent, type CompileContext } from "./universal-compiler.ts";
import { spotQuoteRequest } from "./spot-quote.ts";
import { SOL_MINT } from "../../wallet/model/send.ts";
import { USDC_MINT, USDG_MINT } from "../../wallet/model/usdg.ts";

const ctx: CompileContext = { markets: [{ symbol: "SOL", mark: 125 }], predictEvents: [], multiplyPools: [], lendPools: [] };
const trade = (text: string, c = ctx) => compileUniversalIntent(text, c).execution;

test("a $50 sale remains USD-denominated; quote raw SOL using its compiled price and nine decimals", () => {
  for (const text of ["sell SOL $50 spot, no leverage", "sell SOL $50", "sell $50 SOL spot"]) {
    const spec = trade(text);
    assert.equal(spec.amount, 50);
    assert.equal(spec.unit, "USDC");
    assert.deepEqual(spotQuoteRequest(spec, spec.amount), { inputMint: SOL_MINT, outputMint: USDC_MINT, amount: "400000000", slippageBps: 100 });
    assert.equal(spotQuoteRequest(spec, 25).amount, "200000000"); // inline USD edit
  }
  const buy = trade("buy SOL $0.01 spot, no leverage");
  assert.deepEqual(spotQuoteRequest(buy, buy.amount), { inputMint: USDC_MINT, outputMint: SOL_MINT, amount: "10000", slippageBps: 100 });
  const native = trade("sell 0.1 SOL spot, no leverage");
  assert.equal(native.unit, "SOL");
  assert.equal(spotQuoteRequest(native, native.amount).amount, "100000000");
});

test("non-SOL sales use the resolved mint's units, rounding down only at the raw atom", () => {
  const text = "sell EXAMPLE $0.29 spot, no leverage";
  const token = { mint: USDG_MINT, symbol: "EXAMPLE", decimals: 8, price: 0.1, multiplier: 1 };
  const spec = trade(text, { ...ctx, resolvedSpot: token });
  assert.deepEqual(spotQuoteRequest(spec, spec.amount), { inputMint: USDG_MINT, outputMint: USDC_MINT, amount: "290000000", slippageBps: 100 });
  const scaled = trade(text, { ...ctx, resolvedSpot: { ...token, price: 3, multiplier: 1.0025 } });
  assert.equal(spotQuoteRequest(scaled, 1).amount, "33250207");
});

test("fail closed without price, decimals or mint; never substitute a sample SOL price or mint", () => {
  const sell = "sell SOL $50 spot, no leverage";
  for (const mark of [0, null, NaN, -10]) {
    const spec = trade(sell, { ...ctx, markets: [{ symbol: "SOL", mark }] });
    assert.throws(() => spotQuoteRequest(spec, 50));
  }
  for (const resolvedSpot of [null, { mint: USDG_MINT, symbol: "EXAMPLE", price: 2 },
    { mint: USDG_MINT, symbol: "EXAMPLE", decimals: 6, price: null }]) {
    const spec = trade("sell EXAMPLE $50 spot, no leverage", { ...ctx, resolvedSpot });
    assert.throws(() => spotQuoteRequest(spec, 50));
  }
});
