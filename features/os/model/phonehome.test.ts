import assert from "node:assert/strict";
import { test } from "node:test";
import { listIds, moveOf, movers, opensOnBoard, shelf } from "./phonehome.ts";
import type { MarketRow } from "../../perps/useLive.ts";

// The owner's request (29 Nov 2026): on a phone, open on a watchlist of the chosen markets, as TradingView's app does.
const row = (symbol: string, o: Partial<MarketRow>): MarketRow => ({
  symbol, name: symbol, logo: null, tags: [], category: "Crypto", postOnly: false, hours: null, session: null, earnings: null,
  maxLeverage: 20, baseLotsDecimals: 2, takerFee: 0, makerFee: 0, maintenanceBps: 0, fundingInterval: 3600, fundingStart: 0,
  mark: 100, oracle: 100, mid: 100, prev: 100, change: 0, volume: 1e6, openInterest: 0, funding: 0, dp: 2, tick: .01, ...o,
});
const markets = [
  row("BTC", { volume: 9e8, change: .004, mark: 59_600, prev: 59_362 }),
  row("ETH", { volume: 5e8, change: -.012 }),
  row("SOL", { volume: 3e8, change: .021 }),
  row("NVDA", { category: "Stocks", volume: 2e8, change: .05 }),
  row("GOLD", { category: "Commodities", volume: 1e8, change: -.003 }),
  row("OLD", { category: "Legacy", volume: 9e9, change: .5 }),
  row("THIN", { volume: 5e4, change: .4 }),
  row("DEAD", { volume: 8e8, mark: null }),
];

test("a list: the trader's own in their order, or the most traded, gainers and losers (Legacy and unpriced left out)", () => {
  assert.deepEqual(listIds("watch", ["SOL", "tk:So11111111111111111111111111111111111111112", "BTC"], markets),
    ["SOL", "tk:So11111111111111111111111111111111111111112", "BTC"]);
  assert.deepEqual(listIds("volume", [], markets, 4), ["BTC", "ETH", "SOL", "NVDA"]);
  assert.deepEqual(listIds("gainers", [], markets), ["THIN", "NVDA", "SOL", "BTC"]);
  assert.deepEqual(listIds("losers", [], markets), ["ETH", "GOLD"]);
});

test("the move today: from the previous close, else worked back from the change", () => {
  assert.equal(moveOf({ mark: 59_600, prev: 59_362, change: .004 }), 238);
  assert.ok(Math.abs(moveOf({ mark: 110, prev: null, change: .1 })! - 10) < 1e-9);
  assert.equal(moveOf({ mark: null, prev: 100, change: 0 }), null);
  assert.equal(moveOf({ mark: 100, prev: null, change: null }), null);
});

test("Explore: a category's most traded markets, and the day's movers that trade", () => {
  assert.deepEqual(shelf(markets, "Crypto").map((m) => m.symbol), ["BTC", "ETH", "SOL", "THIN"]);
  assert.deepEqual(shelf(markets, "FX"), []);
  const m = movers(markets);
  assert.deepEqual([m.up.map((x) => x.symbol), m.down.map((x) => x.symbol)], [["NVDA", "SOL", "BTC"], ["ETH", "GOLD"]]);
});

test("an address that names a board, a market, a tool or a token opens on the board, not the watchlist", () => {
  for (const q of ["?market=BTC", "?board=earn", "?ws=abc", "?add=maker", "?token=So11111111111111111111111111111111111111112"]) assert.equal(opensOnBoard(q), true, q);
  for (const q of ["", "?utm_source=x", "?ref=abc"]) assert.equal(opensOnBoard(q), false, q);
});
