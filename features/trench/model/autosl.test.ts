import test from "node:test";
import assert from "node:assert/strict";
import { autoExitSlippageBps, configForPreset, createArmedRule, evaluateArmedRule, rulePnlPct } from "./autosl.ts";

test("2x Moonbag Auto TP/SL fires 50% at +100%, tracks peak, and fires trailing stop on pullback", () => {
  const cfg = configForPreset("moonbag");
  const rule = createArmedRule({
    owner: "Wallet111",
    mint: "MintAAA",
    symbol: "QTC",
    icon: null,
    decimals: 6,
    payoutUnit: "SOL",
    entryPrice: 1.0,
    entryAmount: 1000,
    config: cfg,
    now: 1700000000000,
  })!;
  assert.ok(rule);
  assert.equal(rule.tpLevels.length, 2);

  // Price rises to $1.50 (+50%): no trigger yet, peak updates to 1.50
  const e1 = evaluateArmedRule(rule, 1.5);
  assert.equal(e1.trigger, null);
  assert.equal(e1.nextPeakPrice, 1.5);
  rule.peakPrice = e1.nextPeakPrice;

  // Price hits $2.05 (+105%): TP1 (+100%, 50% sell = 500 tokens) triggers!
  const e2 = evaluateArmedRule(rule, 2.05);
  assert.equal(e2.trigger?.kind, "tp");
  assert.equal(e2.trigger?.tpIndex, 0);
  assert.equal(e2.trigger?.sellAmount, 500);
  rule.peakPrice = e2.nextPeakPrice;
  rule.tpLevels[0].fired = true;
  rule.remainingAmount = 500;

  // Price peaks at $2.50 then drops 22% to $1.95 -> Trailing stop (20% from $2.50 = $2.00) fires on remaining 500!
  rule.peakPrice = evaluateArmedRule(rule, 2.5).nextPeakPrice;
  const e3 = evaluateArmedRule(rule, 1.95);
  assert.equal(e3.trigger?.kind, "trailing");
  assert.equal(e3.trigger?.sellAmount, 500);
  assert.equal(Math.round(rulePnlPct(rule, 1.95)!), 95);
});

test("Hard Stop-Loss protects capital immediately when price drops past SL threshold", () => {
  const cfg = configForPreset("scalp"); // TP +50%, SL -20%
  const rule = createArmedRule({
    owner: "Wallet111",
    mint: "MintBBB",
    symbol: "NVDAx",
    icon: null,
    decimals: 8,
    payoutUnit: "USD",
    entryPrice: 150,
    entryAmount: 10,
    config: cfg,
  })!;
  const res = evaluateArmedRule(rule, 118); // -21.3%
  assert.equal(res.trigger?.kind, "sl");
  assert.equal(res.trigger?.sellAmount, 10);
});

test("audit regressions: unique monotonic rule IDs and asset-class auto-exit slippage", () => {
  const cfg = configForPreset("scalp");
  const r1 = createArmedRule({ owner: "A", mint: "Mint11111111", symbol: "AAA", icon: null, decimals: 6, assetClass: "meme", payoutUnit: "SOL", entryPrice: 1, entryAmount: 100, config: cfg, now: 1700000000000 });
  const r2 = createArmedRule({ owner: "A", mint: "Mint11111111", symbol: "AAA", icon: null, decimals: 6, assetClass: "meme", payoutUnit: "SOL", entryPrice: 1, entryAmount: 100, config: cfg, now: 1700000000000 });
  assert.ok(r1 && r2 && r1.id !== r2.id);
  assert.equal(autoExitSlippageBps("stock"), 150);
  assert.equal(autoExitSlippageBps("preipo"), 150);
  assert.equal(autoExitSlippageBps("meme"), 450);
});
