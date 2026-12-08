import assert from "node:assert/strict";
import test from "node:test";
import { applyOptimistic, type OptimisticAction } from "./optimistic.ts";
import type { Pos, Resting } from "./account.ts";

const mkPos = (overrides: Partial<Pos> = {}): Pos => ({
  symbol: "SOL",
  side: "long",
  size: 2,
  entry: 150,
  mark: 152,
  liq: 100,
  margin: 60,
  pnl: 4,
  tp: null,
  sl: null,
  sub: 0,
  isolated: false,
  value: 304,
  held: 60,
  pnlPct: 0.066,
  lev: 5,
  ...overrides,
});

const mkOrder = (overrides: Partial<Resting> = {}): Resting => ({
  id: "ord-1",
  sequence: "42",
  symbol: "SOL",
  side: "buy",
  price: 145,
  size: 1,
  filled: 0,
  sub: 0,
  ...overrides,
});

test("applyOptimistic prepends pending limit orders and hides cancelled orders immediately", () => {
  const now = 1_700_000_000_000;
  const actions: OptimisticAction[] = [
    { id: "c1", owner: "W", kind: "cancel", symbol: "SOL", sub: 0, orderId: "ord-1", createdAt: now, state: "submitting" },
    { id: "l1", owner: "W", kind: "limit", symbol: "BTC", side: "long", size: 0.1, price: 90_000, sub: 0, createdAt: now, state: "sent" },
  ];
  const res = applyOptimistic({ positions: [], orders: [mkOrder()] }, actions, [{ symbol: "BTC", mark: 91_000 }], now + 50);
  assert.equal(res.orders.length, 1);
  assert.equal(res.orders[0].id, "opt:l1");
  assert.equal(res.orders[0].symbol, "BTC");
  assert.equal(res.orders[0].side, "buy");
});

test("applyOptimistic previews new market opens and partial/full closes and drops failed or expired rows", () => {
  const now = 1_700_000_000_000;
  const openAction: OptimisticAction = {
    id: "m1", owner: "W", kind: "market", symbol: "ETH", side: "short", size: 1, price: 3000, leverage: 10, sub: 0, createdAt: now, state: "sent",
  };
  const closeHalf: OptimisticAction = {
    id: "x1", owner: "W", kind: "close", symbol: "SOL", sub: 0, fraction: 0.5, createdAt: now, state: "submitting",
  };
  const failed: OptimisticAction = {
    id: "f1", owner: "W", kind: "market", symbol: "DOGE", side: "long", size: 100, price: 0.2, sub: 0, createdAt: now, state: "failed",
  };
  const res = applyOptimistic(
    { positions: [mkPos()], orders: [] },
    [openAction, closeHalf, failed],
    [{ symbol: "ETH", mark: 3000 }, { symbol: "SOL", mark: 152 }],
    now + 100,
  );
  assert.equal(res.positions.length, 2);
  assert.equal(res.positions[0].symbol, "ETH");
  assert.equal(res.positions[0].side, "short");
  assert.equal(res.positions[1].symbol, "SOL");
  assert.equal(res.positions[1].size, 1);

  // After 10s expiry, optimistic state clears cleanly back to chain truth
  const expired = applyOptimistic({ positions: [mkPos()], orders: [] }, [openAction, closeHalf], [{ symbol: "ETH", mark: 3000 }], now + 11_000);
  assert.equal(expired.positions.length, 1);
  assert.equal(expired.positions[0].size, 2);
});

test("applyOptimistic deduplicates landed limit orders and previews inline replace edits at t=0ms", () => {
  const now = 1_700_000_000_000;
  const landedChainOrder = mkOrder({ id: "chain-99", symbol: "SOL", side: "Ask", price: 155, size: 2, filled: 0, sub: 0 });
  const optSell: OptimisticAction = {
    id: "l2", owner: "W", kind: "limit", symbol: "SOL", side: "short", size: 2, price: 155, sub: 0, createdAt: now, state: "landed", landedAt: now + 200,
  };
  const deduped = applyOptimistic({ positions: [], orders: [landedChainOrder] }, [optSell], [{ symbol: "SOL", mark: 152 }], now + 300);
  assert.equal(deduped.orders.length, 1, "should not duplicate Pending row once matching order is on chain");
  assert.equal(deduped.orders[0].id, "chain-99");

  const replaceEdit: OptimisticAction = {
    id: "r1", owner: "W", kind: "replace", symbol: "SOL", sub: 0, orderId: "chain-99", price: 156.5, size: 2, createdAt: now + 400, state: "submitting",
  };
  const replaced = applyOptimistic({ positions: [], orders: [landedChainOrder] }, [replaceEdit], [{ symbol: "SOL", mark: 152 }], now + 450);
  assert.equal(replaced.orders.length, 1);
  assert.equal(replaced.orders[0].price, 156.5);
});

test("applyOptimistic preserves TP and SL on both market opens and resting limit orders", () => {
  const now = 1_700_000_000_000;
  const mktWithTpSl: OptimisticAction = {
    id: "m-tp", owner: "W", kind: "market", symbol: "SOL", side: "long", size: 1, price: 70, leverage: 5, tp: 78, sl: 66, sub: 0, createdAt: now, state: "sent",
  };
  const limWithTpSl: OptimisticAction = {
    id: "l-tp", owner: "W", kind: "limit", symbol: "BTC", side: "short", size: 0.01, price: 62_000, tp: 59_000, sl: 63_500, sub: 0, createdAt: now, state: "sent",
  };
  const res = applyOptimistic({ positions: [], orders: [] }, [mktWithTpSl, limWithTpSl], [{ symbol: "SOL", mark: 70 }, { symbol: "BTC", mark: 61_000 }], now + 50);
  assert.equal(res.positions[0].tp, 78);
  assert.equal(res.positions[0].sl, 66);
  assert.equal(res.orders[0].tp, 59_000);
  assert.equal(res.orders[0].sl, 63_500);
});
