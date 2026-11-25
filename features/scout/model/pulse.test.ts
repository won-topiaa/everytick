import assert from "node:assert/strict";
import test from "node:test";
import { parseIntent, planOrder } from "./pulse.ts";

const symbols = ["SOL", "BTC", "NVDA", "JTO"];

test("an order request keeps the side, leverage, and dollars", () => {
  const intent = parseIntent("Long SOL 5x with $200", symbols, "BTC");
  assert.equal(intent.kind, "order");
  if (intent.kind !== "order") return;
  assert.deepEqual(intent.order, { symbol: "SOL", side: "long", leverage: 5, marginUsd: 200 });
});

test("the plan uses the live mark", () => {
  const plan = planOrder({ symbol: "SOL", side: "long", leverage: 5, marginUsd: 200 }, 89.78, 2, 0.00035, 2, 25);
  assert.ok(plan);
  assert.equal(plan!.notional, 1000);
  assert.ok(Math.abs(plan!.size - 1000 / 89.78) < 1e-9);
  assert.equal(plan!.entry, 89.78);
  assert.ok(plan!.takeProfit > plan!.entry);
  assert.ok(plan!.stopLoss < plan!.entry);
  assert.ok(plan!.phoenixFee > 0);
  assert.ok(plan!.everytickFee > 0);
});

test("a lens request names the market", () => {
  const intent = parseIntent("Show me what matters for NVDA", symbols, "SOL");
  assert.equal(intent.kind, "lens");
  if (intent.kind === "lens") assert.equal(intent.symbol, "NVDA");
});

test("an open question is left open", () => {
  assert.equal(parseIntent("Why is the book thin today?", symbols, "SOL").kind, "open");
});

test("gamma and options questions open an options tab", () => {
  const syms = [...symbols, "GOLD"];
  assert.deepEqual(parseIntent("SOL gamma levels", syms, "BTC"), { kind: "options", symbol: "SOL" });
  assert.deepEqual(parseIntent("where is the call wall", syms, "NVDA"), { kind: "options", symbol: "NVDA" });
  assert.deepEqual(parseIntent("Gold options levels", syms, "SOL"), { kind: "options", symbol: "GOLD" });
  assert.deepEqual(parseIntent("비트코인 감마 레벨", syms, "SOL"), { kind: "options", symbol: "BTC" });
  assert.deepEqual(parseIntent("Which markets are below their gamma flip?", syms, "SOL"), { kind: "board" });
  assert.equal(parseIntent("Long SOL 5x with $200", syms, "SOL").kind, "order");
  assert.equal(parseIntent("Alert me if BTC loses 60k", syms, "SOL").kind, "alert");
});
