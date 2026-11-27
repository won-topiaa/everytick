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
