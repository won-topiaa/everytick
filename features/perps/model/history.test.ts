import { test } from "node:test";
import assert from "node:assert/strict";
import { readFills, readFunding, whenText } from "./history.ts";

// rows as perp-api.phoenix.trade returned them on 18 Nov 2026
const TRADES = { data: [
  { marketSymbol: "SOL", signature: "cBd49S7CSNv9TDZMX6Agw6CAGW5wy32nHsY2ttEfGbV9bLab5YJxbGjSUvLtVieJiq87qXwEv3eE4HFeqfhAwQK", timestamp: "2026-11-17T23:57:26Z", baseLotsBefore: "2469.35", baseLotsAfter: "3814.55", baseLotsDelta: "1345.2", price: "75.25600327088908", realizedPnl: "0", fees: "31.888829", liquidity: "taker", tradeType: "market" },
  { marketSymbol: "SOL", signature: null, timestamp: "2026-11-18T01:00:00Z", baseLotsDelta: "-100", price: "76.1", realizedPnl: "84.4", fees: "2.4", liquidity: "maker" },
  { marketSymbol: "SOL", timestamp: "2026-11-18T02:00:00Z", baseLotsDelta: "0", price: "76.1" },
], hasMore: false };
const FUNDING = { events: [{ timestamp: "2026-11-18T06:00:00Z", symbol: "SOL", fundingPayment: "-3.433095", fundingRatePercentage: "0.001198", positionSize: "3814.55", positionSide: "Long" }], hasMore: false };

test("a fill's side and size are the sign and the size of its change in position", () => {
  const f = readFills(TRADES);
  assert.equal(f.length, 2, "a row that changed nothing is not a fill");
  assert.deepEqual(f[0], { t: Date.parse("2026-11-18T01:00:00Z"), symbol: "SOL", side: "sell", size: 100, price: 76.1, pnl: 84.4, fee: 2.4, maker: true, signature: null });
  assert.equal(f[1].side, "buy"); assert.equal(f[1].size, 1345.2); assert.equal(f[1].pnl, null, "an opening fill took no profit"); assert.equal(f[1].maker, false);
  assert.ok(f[1].signature);
});
test("funding: negative is paid", () => {
  assert.deepEqual(readFunding(FUNDING), [{ t: Date.parse("2026-11-18T06:00:00Z"), symbol: "SOL", amount: -3.433095, size: 3814.55, ratePct: 0.001198, side: "long" }]);
});
test("nothing, or not an answer, is no rows and never a throw", () => {
  for (const v of [null, undefined, {}, { data: null }, "x", { data: [{}] }]) { assert.deepEqual(readFills(v), []); assert.deepEqual(readFunding(v), []); }
});
test("older shapes still read (side and size given outright)", () => {
  assert.equal(readFills([{ symbol: "BTC", side: "ask", baseQty: "0.5", price: "64000", time: 1794960000 }])[0].side, "sell");
});
test("when: the hour today, the day before today", () => {
  const now = new Date(2026, 10, 18, 15, 0).getTime();
  assert.equal(whenText(new Date(2026, 10, 18, 9, 5).getTime(), now), "09:05");
  assert.equal(whenText(new Date(2026, 10, 17, 23, 57).getTime(), now), "17 Nov 23:57");
  assert.equal(whenText(0, now), "");
});

test("missing funding fields stay unknown and short sizes display as magnitudes", () => {
  const rows = readFunding([{ symbol: "SOL", payment: "0", positionSize: "-4", fundingRatePercentage: null }, { symbol: "ETH", payment: null }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].size, 4);
  assert.equal(rows[0].ratePct, null);
  assert.equal(readFunding([{symbol: "ETH", payment: 1}])[0].size, null);
});
