import test from "node:test";
import assert from "node:assert/strict";
import {
  BASKETS,
  basketBySymbol,
  composeAllBasketRows,
  composeBasketBook,
  composeBasketCandles,
  composeBasketRow,
  detectBasketPositions,
  isBasketSymbol,
} from "./baskets.ts";
import type { Book, MarketRow } from "../useLive.ts";
import type { Pos } from "./account.ts";
import type { Bar } from "../../charts/server/bars.ts";

function mockRow(symbol: string, mark: number, opts: Partial<MarketRow> = {}): MarketRow {
  return {
    symbol,
    name: symbol,
    logo: null,
    tags: [],
    category: "Stocks",
    postOnly: false,
    isolatedOnly: false,
    hours: "24/7",
    session: null,
    earnings: null,
    maxLeverage: 20,
    baseLotsDecimals: 2,
    takerFee: 0.0002,
    makerFee: 0,
    maintenanceBps: 250,
    fundingInterval: 3600,
    fundingStart: 0,
    mark,
    oracle: mark,
    mid: mark,
    prev: mark,
    change: 0.02,
    volume: 100_000,
    openInterest: 1000,
    funding: 0.0001,
    dp: 2,
    tick: 0.01,
    ...opts,
  };
}

test("every basket definition has weights summing to 1.0 and <= 5 legs for 1-bundle atomic Jito execution", () => {
  for (const b of BASKETS) {
    assert.ok(b.legs.length >= 2 && b.legs.length <= 5, b.symbol + " leg count");
    const sum = b.legs.reduce((s, l) => s + l.weight, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `${b.symbol} weight sum ${sum}`);
    assert.equal(isBasketSymbol(b.symbol), true);
    assert.equal(basketBySymbol(b.symbol.toLowerCase())?.symbol, b.symbol);
  }
  assert.equal(isBasketSymbol("SOL"), false);
});

test("composeBasketRow computes base-1000 mark, weighted change/funding, bottleneck leverage, and isolatedOnly", () => {
  const et100 = basketBySymbol("ET100")!;
  const map = new Map<string, MarketRow>();
  for (const leg of et100.legs) {
    map.set(leg.symbol, mockRow(leg.symbol, leg.anchor, { maxLeverage: leg.symbol === "NVDA" ? 15 : 20, change: 0.05 }));
  }
  const row = composeBasketRow(et100, map)!;
  assert.equal(row.symbol, "ET100");
  assert.equal(row.category, "Indices");
  assert.equal(row.mark, 1000);
  assert.equal(row.maxLeverage, 15);
  assert.equal(row.isolatedOnly, false);
  assert.ok(Math.abs((row.change ?? 0) - 0.05) < 1e-9);

  // Move all constituents +10% -> index mark becomes 1100.00
  for (const leg of et100.legs) {
    map.set(leg.symbol, mockRow(leg.symbol, leg.anchor * 1.1));
  }
  const up = composeBasketRow(et100, map)!;
  assert.equal(up.mark, 1100);

  // METALS inherits isolatedOnly=true from GOLD/SILVER
  const metals = basketBySymbol("METALS")!;
  const mMap = new Map<string, MarketRow>([
    ["GOLD", mockRow("GOLD", 3656.2, { category: "Commodities", maxLeverage: 25, isolatedOnly: true })],
    ["SILVER", mockRow("SILVER", 43.772, { category: "Commodities", maxLeverage: 25, isolatedOnly: true })],
  ]);
  const mRow = composeBasketRow(metals, mMap)!;
  assert.equal(mRow.isolatedOnly, true);
  assert.equal(mRow.maxLeverage, 25);
  assert.equal(composeAllBasketRows(mMap).length, 1);
});

test("composeBasketBook builds monotonic executable bid/ask ladders from constituent books", () => {
  const metals = basketBySymbol("METALS")!;
  const markets = new Map<string, MarketRow>([
    ["GOLD", mockRow("GOLD", 3656.2)],
    ["SILVER", mockRow("SILVER", 43.772)],
  ]);
  const books = new Map<string, Book>([
    ["GOLD", { bids: [[3655, 50], [3650, 100]], asks: [[3657, 50], [3662, 100]], mid: 3656 }],
    ["SILVER", { bids: [[43.75, 5000], [43.70, 10000]], asks: [[43.80, 5000], [43.85, 10000]], mid: 43.775 }],
  ]);
  const book = composeBasketBook(metals, markets, books)!;
  assert.ok(book.bids.length >= 3);
  assert.ok(book.asks.length >= 3);
  assert.ok(book.asks[0][0] > book.bids[0][0], "positive spread");
  for (let i = 1; i < book.asks.length; i++) assert.ok(book.asks[i][0] > book.asks[i - 1][0]);
  for (let i = 1; i < book.bids.length; i++) assert.ok(book.bids[i][0] < book.bids[i - 1][0]);
});

test("composeBasketCandles aligns constituent bars and forward-fills missing quiet bars", () => {
  const metals = basketBySymbol("METALS")!;
  const gBars: Bar[] = [
    { time: 1000, open: 3656.2, high: 3660, low: 3650, close: 3656.2, volume: 1000, baseVolume: 0.27, count: 1 },
    { time: 1060, open: 3656.2, high: 3700, low: 3656.2, close: 3692.762, volume: 2000, baseVolume: 0.54, count: 1 },
  ];
  const sBars: Bar[] = [
    { time: 1000, open: 43.772, high: 44, low: 43.5, close: 43.772, volume: 500, baseVolume: 11.4, count: 1 },
    // t=1060 omitted -> forward-filled from 43.772
  ];
  const bars = composeBasketCandles(metals, new Map([["GOLD", gBars], ["SILVER", sBars]]));
  assert.equal(bars.length, 2);
  assert.equal(bars[0].close, 1000);
  // GOLD +1% * 0.65 weight = +0.65% -> 1006.50
  assert.equal(bars[1].close, 1006.5);
  assert.ok(bars[1].high >= bars[1].close && bars[1].low <= bars[1].open);
});

test("detectBasketPositions groups complete same-direction basket legs and leaves standalone positions untouched", () => {
  const pos = (symbol: string, side: "long" | "short", value: number, pnl: number, sub = 0): Pos => ({
    symbol,
    sub,
    side,
    size: 1,
    entry: 100,
    mark: 105,
    liq: 50,
    pnl,
    pnlPct: 0.05,
    value,
    lev: 10,
    held: value / 10,
    margin: value / 10,
    isolated: false,
    tp: null,
    sl: null,
  });
  const positions = [
    pos("GOLD", "long", 650, 12, 1),
    pos("SILVER", "long", 350, 8, 2),
    pos("SOL", "short", 500, -5, 0),
  ];
  const { baskets, claimedKeys } = detectBasketPositions(positions, [mockRow("METALS", 1012, { category: "Indices" })]);
  assert.equal(baskets.length, 1);
  assert.equal(baskets[0].def.symbol, "METALS");
  assert.equal(baskets[0].totalSizeUsd, 1000);
  assert.equal(baskets[0].totalPnlUsd, 20);
  assert.equal(claimedKeys.has("GOLD:1"), true);
  assert.equal(claimedKeys.has("SILVER:2"), true);
  assert.equal(claimedKeys.has("SOL:0"), false);
});
