import { test } from "node:test";
import assert from "node:assert/strict";
import { applyOptimisticStockFill, phaseWords, pricePerShare, sharesOfQ32, sharesText, decimalText, atomsText } from "./mesh.ts";

test("a Q32 exposure is shares; $10 for 0.0643 NVDA is about $155.50 a share", () => {
  const s = sharesOfQ32("276161368")!;
  assert.ok(Math.abs(s - 0.0642988) < 1e-7, String(s));
  assert.ok(Math.abs(pricePerShare(10, s)! - 155.524) < 0.001);
  assert.equal(sharesOfQ32("x"), null); assert.equal(sharesOfQ32(null), null); assert.equal(pricePerShare(10, 0), null);
  assert.equal(sharesText(s), "0.064299"); assert.equal(sharesText(null), "—");
});

test("every phase reads as what happened, and the end states say so", () => {
  assert.equal(phaseWords("RECONCILED").done, true);
  assert.equal(phaseWords("FAILED").failed, true);
  assert.equal(phaseWords("SUBMITTED").done, false);
  assert.match(phaseWords("PREFLIGHT_REJECTED").text, /Nothing was spent/);
});

test("amounts go to StockMesh as plain decimals cut to the asset's places; sell all is every atom", () => {
  assert.equal(decimalText("100.1234567", 6), "100.123456");
  assert.equal(decimalText("0.0000001", 9), "0.0000001");
  assert.equal(decimalText("1,000", 6), "1000");
  assert.equal(decimalText("0.000", 6), null);
  assert.equal(decimalText("1e-7", 9), null);
  assert.equal(atomsText("1234567", 6), "1.234567");
  assert.equal(atomsText("1000000", 6), "1");
  assert.equal(atomsText("5", 8), "0.00000005");
});

test("applyOptimisticStockFill updates cash and share balances immediately for buy and sell", () => {
  const base = {
    holdings: [{ instrument: "NVDA", symbol: "NVDAx", issuer: "Backed", mint: "MINT1", rawDecimals: 8, atoms: "100000000" }],
    usdc: 500,
    sol: 2,
    at: 1000,
  };
  const bought = applyOptimisticStockFill(base, {
    side: "BUY", instrument: "NVDA", pay: "USDC", spend: 150, estShares: 1.25, estProceedsUsd: null, now: 2000,
  });
  assert.equal(bought.usdc, 350);
  assert.equal(bought.holdings[0].atoms, "225000000");

  const sold = applyOptimisticStockFill(bought, {
    side: "SELL", instrument: "NVDA", pay: "USDC", spend: 0.5, estShares: null, estProceedsUsd: 75, mint: "MINT1", now: 3000,
  });
  assert.equal(sold.usdc, 425);
  assert.equal(sold.holdings[0].atoms, "175000000");
});
