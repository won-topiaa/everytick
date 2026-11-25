import { test } from "node:test";
import assert from "node:assert/strict";
import { phoenixBook, phoenixCancel, phoenixClose, phoenixCollateral, phoenixOrder, poolClose, poolOpen } from "./perps.ts";

const W = "14s1CkKj8VUZGjW3jeRAA1KLLHuzbULDczRUmHjQEko";
const bad = (r: unknown) => typeof r === "object" && r !== null && "problem" in r;

test("a Phoenix order: the wallet is the key's, never a session key or another fee payer; kinds outside the three are refused", () => {
  const r = phoenixOrder({ symbol: "sol", side: "long", size: 0.5, authority: "X", positionAuthority: "Y", feePayer: "Z" }, W) as Record<string, unknown>;
  assert.equal(r.authority, W); assert.equal(r.symbol, "SOL"); assert.equal(r.kind, "market"); assert.equal(r.quantity, 0.5);
  assert.ok(!("positionAuthority" in r) && !("feePayer" in r));
  assert.equal(r.slippage, 0.01); assert.equal(r.subaccount, 0); assert.equal(r.reduceOnly, false);
  for (const type of ["delegate", "maker-setup", "discount", "withdraw", "scale"]) assert.ok(bad(phoenixOrder({ type, symbol: "SOL", side: "long", size: 1 }, W)), type);
});
test("a Phoenix order needs a side, a size above 0, and a price for limit and stop; exits and time in force are checked", () => {
  assert.ok(bad(phoenixOrder({ symbol: "SOL", side: "up", size: 1 }, W)));
  assert.ok(bad(phoenixOrder({ symbol: "SOL", side: "long", size: 0 }, W)));
  assert.ok(bad(phoenixOrder({ type: "limit", symbol: "SOL", side: "long", size: 1 }, W)));
  assert.ok(bad(phoenixOrder({ type: "limit", symbol: "SOL", side: "long", size: 1, price: 100, timeInForce: "fok" }, W)));
  assert.ok(bad(phoenixOrder({ symbol: "SOL", side: "long", size: 1, takeProfit: -5 }, W)));
  assert.ok(bad(phoenixOrder({ symbol: "SOL", side: "long", size: 1, slippageBps: 2000 }, W)));
  const l = phoenixOrder({ type: "limit", symbol: "BTC", side: "sell", size: "0.01", price: "70000", timeInForce: "post", subaccount: 2 }, W) as Record<string, unknown>;
  assert.deepEqual([l.side, l.quantity, l.price, l.tif, l.subaccount], ["short", 0.01, 70000, "post", 2]);
});
test("closing on Phoenix: the opposite side, reduce-only, the whole size or a fraction cut to the lot step", () => {
  const all = phoenixClose({ symbol: "SOL" }, W, { size: 2.5, step: 0.01 }) as Record<string, unknown>;
  assert.deepEqual([all.side, all.quantity, all.reduceOnly], ["short", 2.5, true]);
  const half = phoenixClose({ symbol: "SOL", fraction: 0.333 }, W, { size: -2.5, step: 0.01 }) as Record<string, unknown>;
  assert.deepEqual([half.side, half.quantity], ["long", 0.83]);
  assert.ok(bad(phoenixClose({ symbol: "SOL" }, W, null)));
  assert.ok(bad(phoenixClose({ symbol: "SOL", fraction: 0.001 }, W, { size: 1, step: 0.01 })));
  assert.ok(bad(phoenixClose({ symbol: "SOL", fraction: 2 }, W, { size: 1, step: 0.01 })));
});
test("cancel one order by sequence, or all in a market; collateral moves are deposit or withdraw", () => {
  assert.deepEqual(phoenixCancel({ symbol: "SOL" }, W), { kind: "cancel-all", authority: W, symbol: "SOL", subaccount: 0 });
  const one = phoenixCancel({ symbol: "SOL", sequence: "123", price: 150, side: "long" }, W) as { orders: unknown[] };
  assert.deepEqual(one.orders, [{ orderSequenceNumber: "123", price: 150, side: "long" }]);
  assert.ok(bad(phoenixCancel({ symbol: "SOL", sequence: "x" }, W)));
  assert.deepEqual(phoenixCollateral({ action: "deposit", amount: 25 }, W), { kind: "deposit", authority: W, amount: 25 });
  assert.ok(bad(phoenixCollateral({ action: "send", amount: 25 }, W)));
  assert.ok(bad(phoenixCollateral({ action: "withdraw", amount: 0 }, W)));
});
test("pool venues: the wallet is the key's, collateral, leverage and slippage are bounded", () => {
  const o = poolOpen("gmx", { market: "M", side: "short", collateral: 25, leverage: 5, wallet: "OTHER" }, W) as Record<string, unknown>;
  assert.deepEqual([o.wallet, o.pay, o.amount, o.leverage, o.slippageBps], [W, "USDC", 25, 5, 50]);
  assert.ok(bad(poolOpen("jupiter", { market: "M", side: "long", collateral: 25, leverage: 1 }, W)));
  assert.ok(bad(poolOpen("jupiter", { market: "M", side: "long", collateral: 25, leverage: 5, pay: "BONK" }, W)));
  assert.ok(bad(poolClose("jupiter", { position: "nope" }, W)));
  assert.equal((poolClose("jupiter", { position: W }, W) as { wallet: string }).wallet, W);
});
test("a Phoenix state in the API's shape: sizes from lots, pnl at the mark, orders with what a cancel needs", () => {
  const payload = { open: true, decimals: { SOL: 2 }, state: { snapshot: { subaccounts: [
    { subaccountIndex: 0, collateral: "150000000", positions: [{ symbol: "SOL", basePositionLots: "-250", entryPriceUsd: "100" }], orders: [{ symbol: "SOL", orders: [{ side: "Bid", priceUsd: "90", sizeRemainingLots: "100", orderSequenceNumber: "77" }] }] },
    { subaccountIndex: 3, collateral: "20000000", positions: [{ symbol: "SOL", basePositionLots: "0" }] },
  ] } } };
  const b = phoenixBook(payload, { SOL: 98 });
  assert.equal(b.collateralUsd, 150);
  assert.deepEqual(b.positions, [{ venue: "phoenix", symbol: "SOL", subaccount: 0, side: "short", size: -2.5, entry: 100, mark: 98, pnlUsd: 5, marginUsd: null }]);
  assert.deepEqual(b.orders, [{ venue: "phoenix", symbol: "SOL", subaccount: 0, side: "long", price: 90, size: 1, sequence: "77" }]);
  assert.deepEqual(phoenixBook(null, {}), { open: false, collateralUsd: null, positions: [], orders: [] });
});
