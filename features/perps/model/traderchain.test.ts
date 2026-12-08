import { test } from "node:test";
import assert from "node:assert/strict";
import { chainSubOf, snapshotOf, triggersOfCollection, triggersOfStops, triggerLists } from "./traderchain.ts";

const ASSETS = new Map([[0, { symbol: "SOL", baseLotsDecimals: 2 }], [1, { symbol: "BTC", baseLotsDecimals: 5 }]]);

test("a decoded account (the live 2,790.54 SOL long read on 16 Nov) gives the API's numbers: lots, collateral, entry", () => {
  // the fields as rise's decodeTrader gave them for 4Yi7…3HqT subaccount 0
  const decoded = { traderSubaccountIndex: 0, state: { quoteLotCollateral: 33210846797n },
    positions: { entries: [{ key: 0n, value: { baseLotPosition: 279054n, virtualQuoteLotPosition: -200239942184n } }] } };
  const s = snapshotOf([chainSubOf(decoded)], ASSETS);
  assert.equal(s.source, "chain");
  const sub = s.snapshot.subaccounts[0];
  assert.equal(sub.subaccountIndex, 0);
  assert.equal(Number(sub.collateral) / 1e6, 33210.846797);
  assert.equal(sub.positions[0].symbol, "SOL");
  assert.equal(Number(sub.positions[0].basePositionLots) / 100, 2790.54);
  // the API said 71.75 (its entry is cut to the tick); the account says 71.7564…
  assert.ok(Math.abs(Number(sub.positions[0].entryPriceUsd) - 71.7564) < 1e-3);
  assert.deepEqual(sub.orders, []);
  assert.equal(s.splines, 0);
});
test("an account that quotes with splines is marked, so callers ask the API for it", () => {
  const s = snapshotOf([chainSubOf({ traderSubaccountIndex: 0, numMarketsWithSplines: 47, state: { quoteLotCollateral: 1n }, positions: { entries: [] } })], ASSETS);
  assert.equal(s.splines, 47);
});
test("shorts keep their sign, empty and unknown positions are left out, subaccounts come in order", () => {
  const s = snapshotOf([
    { sub: 3, collateralLots: "20000000", positions: [{ assetId: 1, baseLots: "-150000", virtualQuoteLots: "105000000000" }] },
    { sub: 0, collateralLots: 5n, positions: [{ assetId: 0, baseLots: 0n, virtualQuoteLots: 0n }, { assetId: 9, baseLots: 1n, virtualQuoteLots: 1n }] },
  ], ASSETS);
  assert.deepEqual(s.snapshot.subaccounts.map((x) => x.subaccountIndex), [0, 3]);
  assert.deepEqual(s.snapshot.subaccounts[0].positions, []);
  const btc = s.snapshot.subaccounts[1].positions[0];
  assert.equal(btc.basePositionLots, "-150000");
  assert.equal(Number(btc.entryPriceUsd), 70000);
});

test("SOL posted as collateral is carried in the API's shape; none, nothing", () => {
  const withSol = snapshotOf([chainSubOf({ traderSubaccountIndex: 0, spotCollaterals: [{ assetIndex: 0xffff0000, balance: 7_000_000_000n }], state: { quoteLotCollateral: 5n }, positions: { entries: [] } })], new Map());
  assert.deepEqual(withSol.snapshot.subaccounts[0].spotCollaterals, [{ symbol: "SOL", balance: "7000000000", decimals: 9 }]);
  const none = snapshotOf([chainSubOf({ traderSubaccountIndex: 0, state: { quoteLotCollateral: 5n }, positions: { entries: [] } })], new Map());
  assert.equal(none.snapshot.subaccounts[0].spotCollaterals, undefined);
});

// Triggers as decoded from the chain on 18 Nov 2026, beside what Phoenix's API listed for the same positions.
const COLLECTION_SHORT = { orders: [{ assetId: 0, isActive: true, usePercent: true, percent: 100,
  greaterTriggerOrder: { triggerPrice: 9600n, executionPrice: 10560n, positionSequenceNumber: 47, isActive: true, executionDirection: 0, tradeSide: 0 },
  lessTriggerOrder: { triggerPrice: 4900n, executionPrice: 4912n, positionSequenceNumber: 47, isActive: true, executionDirection: 1, tradeSide: 0 } }] };
const COLLECTION_LONG = { orders: [{ assetId: 0, isActive: true, usePercent: true, percent: 100,
  greaterTriggerOrder: { triggerPrice: 25111n, executionPrice: 25048n, positionSequenceNumber: 1, isActive: true, executionDirection: 0, tradeSide: 1 },
  lessTriggerOrder: { triggerPrice: 0n, executionPrice: 0n, positionSequenceNumber: 0, isActive: false, executionDirection: 1, tradeSide: 1 } }] };
const STOPS_LONG = { assetId: 1n, isInitialized: true, stopLosses: [
  { triggerPrice: 68200n, executionPrice: 61380n, positionSequenceNumber: 15, isActive: true, executionDirection: 0, tradeSide: 1 },
  { triggerPrice: 63199n, executionPrice: 56879n, positionSequenceNumber: 15, isActive: true, executionDirection: 1, tradeSide: 1 }] };

test("a short's conditional orders: the one below is its take profit, the one above its stop (as the API named them: ctp-…-lt, csl-…-gt)", () => {
  const t = triggersOfCollection(COLLECTION_SHORT);
  assert.equal(t.length, 2);
  const lists = triggerLists(false, 0, 47, t);
  assert.deepEqual(lists.conditionalTakeProfitTriggers, [{ trigger: { triggerPriceTicks: "4900", executionPriceTicks: "4912", side: "bid", usePercent: true, percent: 100 }, status: "active" }]);
  assert.deepEqual(lists.conditionalStopLossTriggers, [{ trigger: { triggerPriceTicks: "9600", executionPriceTicks: "10560", side: "bid", usePercent: true, percent: 100 }, status: "active" }]);
});
test("a long with only a take profit: the unused half of the pair is not a trigger", () => {
  const lists = triggerLists(true, 0, 1, triggersOfCollection(COLLECTION_LONG));
  assert.equal(lists.conditionalTakeProfitTriggers[0].trigger.triggerPriceTicks, "25111");
  assert.equal(lists.conditionalStopLossTriggers, undefined);
});
test("the older pair of stops for one market (tp-1-15-gt, sl-1-15-lt)", () => {
  const lists = triggerLists(true, 1, 15, triggersOfStops(STOPS_LONG));
  assert.equal(lists.takeProfitTriggers[0].trigger.triggerPriceTicks, "68200");
  assert.equal(lists.stopLossTriggers[0].trigger.triggerPriceTicks, "63199");
});
test("a trigger left from an earlier position of the same market is not this position's", () => {
  assert.deepEqual(triggerLists(true, 1, 16, triggersOfStops(STOPS_LONG)), {});
  assert.deepEqual(triggerLists(true, 2, 15, triggersOfStops(STOPS_LONG)), {}, "nor another market's");
});
test("snapshotOf carries a position's triggers in the API's lists, and parseAccount-ready ticks", () => {
  const subs = [{ sub: 1, collateralLots: "1000000", positions: [{ assetId: 1, baseLots: "100", virtualQuoteLots: "-635210000", seq: 15 }] }];
  const s = snapshotOf(subs, new Map([[1, { symbol: "BTC", baseLotsDecimals: 4 }]]), new Map([[1, triggersOfStops(STOPS_LONG)]]));
  const p = s.snapshot.subaccounts[0].positions[0] as unknown as Record<string, { trigger: { triggerPriceTicks: string } }[]>;
  assert.equal(p.takeProfitTriggers[0].trigger.triggerPriceTicks, "68200");
  assert.equal(p.stopLossTriggers[0].trigger.triggerPriceTicks, "63199");
});

test("spot collateral keeps its registered symbol and decimals beside native SOL", () => {
  const sub = chainSubOf({ traderSubaccountIndex: 0, spotCollaterals: [
    { assetIndex: 0xffff0000, balance: 1n }, { assetIndex: 99, balance: 12345n },
  ] });
  const snapshot = snapshotOf([sub], new Map(), undefined, [{ assetIndex: 99, symbol: "cbBTC", decimals: 8 }]);
  assert.deepEqual(snapshot.snapshot.subaccounts[0].spotCollaterals, [
    { symbol: "cbBTC", balance: "12345", decimals: 8 }, { symbol: "SOL", balance: "1", decimals: 9 },
  ]);
});

test("snapshotOf exposes pendingTriggers on zero-lot market entries so resting limit orders show TP/SL lines", () => {
  const subs = [{ sub: 0, collateralLots: "5000000", positions: [{ assetId: 0, baseLots: "0", virtualQuoteLots: "0", seq: 1 }] }];
  const s = snapshotOf(subs, ASSETS, new Map([[0, triggersOfCollection(COLLECTION_LONG)]]));
  assert.equal(s.snapshot.subaccounts[0].positions.length, 0);
  assert.deepEqual(s.snapshot.subaccounts[0].pendingTriggers, [
    { symbol: "SOL", greater: true, triggerTicks: "25111", side: "ask" },
  ]);
});
