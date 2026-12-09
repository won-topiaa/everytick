import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import test from "node:test";
import { compileUniversalIntent } from "../../intent/model/universal-compiler.ts";
import type { Pos, Resting } from "./account.ts";
import {
  canonicalIntentPermitMessage,
  exitExecutionPlan,
  intentToResting,
  isIntentOrderId,
  isRestingLimitPrice,
  makeIntentId,
  mergeAccountWithIntents,
  shouldTriggerExit,
  shouldTriggerIntent,
  stepTrailingIntent,
  type PerpIntent,
  type PositionExitIntent,
} from "./intents.ts";

function sampleIntent(overrides: Partial<PerpIntent> = {}): PerpIntent {
  return {
    id: makeIntentId(1700000000000, 0.25),
    owner: "6PCXexedKBN6x8a3K3zB2B5uB7T8kR4n3m1N9w8P7qRs",
    symbol: "SOL",
    side: "long",
    kind: "limit",
    price: 90,
    size: 2,
    sizeUsd: 180,
    leverage: 10,
    margin: "cross",
    sub: 0,
    reduceOnly: false,
    tp: 105,
    sl: 84,
    slippageBps: 50,
    source: "ticket",
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...overrides,
  };
}

test("isRestingLimitPrice distinguishes resting vs immediately marketable limits", () => {
  assert.equal(isRestingLimitPrice("long", 94.5, { mark: 95, bid: 94.9, ask: 95.1 }), true);
  assert.equal(isRestingLimitPrice("long", 95.1, { mark: 95, bid: 94.9, ask: 95.1 }), false);
  assert.equal(isRestingLimitPrice("short", 95.5, { mark: 95, bid: 94.9, ask: 95.1 }), true);
  assert.equal(isRestingLimitPrice("short", 94.9, { mark: 95, bid: 94.9, ask: 95.1 }), false);
  assert.equal(isRestingLimitPrice("long", 95, { mark: null }), true);
});

test("shouldTriggerIntent fires accurately on limit, stop, stop-limit, and trailing bounds", () => {
  const buyLim = sampleIntent({ side: "long", kind: "limit", price: 90 });
  assert.equal(shouldTriggerIntent(buyLim, { mark: 91, ask: 90.2 }).triggered, false);
  assert.equal(shouldTriggerIntent(buyLim, { mark: 90.1, ask: 90 }).triggered, true);
  assert.equal(shouldTriggerIntent(buyLim, { mark: 95, ask: 80 }).triggered, false);

  const sellLim = sampleIntent({ side: "short", kind: "limit", price: 100 });
  assert.equal(shouldTriggerIntent(sellLim, { mark: 99.5, bid: 99.8 }).triggered, false);
  assert.equal(shouldTriggerIntent(sellLim, { mark: 99.9, bid: 100 }).triggered, true);

  const buyStopLim = sampleIntent({ side: "long", kind: "stop-limit", price: 102, limitPrice: 102.3 });
  assert.equal(shouldTriggerIntent(buyStopLim, { mark: 101.9 }).triggered, false);
  assert.equal(shouldTriggerIntent(buyStopLim, { mark: 102.0 }).triggered, true);

  // Trailing stop sell (closing long): ratchets up with peak and fires on pullback
  let trailSell = sampleIntent({ side: "short", kind: "trailing", trailPct: 0.02, peakPrice: 100, price: 98 });
  const r1 = stepTrailingIntent(trailSell, 110);
  assert.equal(r1.peakPrice, 110);
  assert.equal(Number(r1.triggerPrice.toFixed(4)), 107.8);
  assert.equal(r1.triggered, false);
  trailSell = { ...trailSell, peakPrice: r1.peakPrice, price: r1.triggerPrice };
  const r2 = shouldTriggerIntent(trailSell, { mark: 107.75 });
  assert.equal(r2.triggered, true);
});

test("the price watcher cannot fire a compiled event-conditioned BTC stop", () => {
  const { execution } = compileUniversalIntent("if Fed odds go above 90% short BTC $300, take profit 5%", {
    markets: [{ symbol: "BTC", mark: 92400, maxLeverage: 25 }], lendPools: [], multiplyPools: [],
    predictEvents: [{ provider: "polymarket", eventId: "fed", marketId: "test",
      title: "Fed Decision in December?", outcome: "Rate increase", yes: .2, no: .8 }],
  });
  assert.equal(execution.route, "perp_event_trigger");
  assert.equal(execution.side, "short");
  assert.equal(execution.eventCondition?.currentProb, .2);
  assert.equal(execution.eventCondition?.thresholdProb, .9);
  const stop = sampleIntent({ symbol: execution.symbol, side: execution.side, kind: "stop", price: 92400 });
  const marks = [92500, 92400, 92300];
  assert.deepEqual(marks.map(mark => shouldTriggerIntent(stop, { mark }).triggered), [false, true, true]);
  assert.deepEqual(marks.map(mark => shouldTriggerIntent({ ...stop, eventCondition: execution.eventCondition }, { mark }).triggered), [false, false, false]);
});

test("exitExecutionPlan enforces Reduce-Only Limit for TP and Market (or explicit slLimit) for SL", () => {
  const tpPlan = exitExecutionPlan("tp", { tp: 105, sl: 88 });
  assert.equal(tpPlan.kind, "limit");
  assert.equal(tpPlan.price, 105);
  assert.equal(tpPlan.tif, "gtc");
  assert.equal(tpPlan.reduceOnly, true);

  const slMarketPlan = exitExecutionPlan("sl", { tp: 105, sl: 88 });
  assert.equal(slMarketPlan.kind, "market");
  assert.equal(slMarketPlan.reduceOnly, true);

  const slLimPlan = exitExecutionPlan("sl", { tp: 105, sl: 88, slLimit: 87.5 });
  assert.equal(slLimPlan.kind, "limit");
  assert.equal(slLimPlan.price, 87.5);
  assert.equal(slLimPlan.reduceOnly, true);
});

test("shouldTriggerExit fires TP and SL for both long and short positions", () => {
  assert.equal(shouldTriggerExit({ side: "long", tp: 110, sl: 90 }, 105), null);
  assert.equal(shouldTriggerExit({ side: "long", tp: 110, sl: 90 }, 110), "tp");
  assert.equal(shouldTriggerExit({ side: "long", tp: 110, sl: 90 }, 89.99), "sl");

  assert.equal(shouldTriggerExit({ side: "short", tp: 85, sl: 105 }, 95), null);
  assert.equal(shouldTriggerExit({ side: "short", tp: 85, sl: 105 }, 85), "tp");
  assert.equal(shouldTriggerExit({ side: "short", tp: 85, sl: 105 }, 105.01), "sl");
});

test("mergeAccountWithIntents merges zero-gas orders and overlays position TP/SL cleanly", () => {
  const basePos: Pos = {
    symbol: "SOL",
    side: "long",
    size: 5,
    entry: 92,
    mark: 95,
    liq: 75,
    margin: null,
    pnl: 15,
    tp: null,
    sl: null,
    sub: 0,
    isolated: false,
    value: 475,
    held: 47.5,
    pnlPct: 0.31,
    lev: 10,
  };
  const baseOrd: Resting = {
    symbol: "BTC",
    side: "Buy",
    price: 88000,
    size: 0.01,
    filled: 0,
    id: "BTC:0:12",
    sequence: "12",
    sub: 0,
  };
  const intent = sampleIntent();
  const exit: PositionExitIntent = {
    owner: intent.owner,
    symbol: "SOL",
    sub: 0,
    side: "long",
    tp: 108,
    sl: 87,
    updatedAt: 1700000005000,
  };
  const merged = mergeAccountWithIntents({ positions: [basePos], orders: [baseOrd] }, [intent], [exit]);
  assert.equal(merged.orders.length, 2);
  assert.equal(isIntentOrderId(merged.orders[0].id), true);
  assert.deepEqual(intentToResting(intent), merged.orders[0]);
  assert.equal(merged.positions[0].tp, 108);
  assert.equal(merged.positions[0].sl, 87);
});

test("mergeAccountWithIntents locks zero available margin across simultaneous multi-market intents", () => {
  const intents: PerpIntent[] = [
    sampleIntent({ id: makeIntentId(1700000001000, 0.11), symbol: "SOL", size: 10, price: 100, sizeUsd: 1000, leverage: 10 }),
    sampleIntent({ id: makeIntentId(1700000002000, 0.22), symbol: "BTC", size: 0.01, price: 100000, sizeUsd: 1000, leverage: 10 }),
    sampleIntent({ id: makeIntentId(1700000003000, 0.33), symbol: "ETH", kind: "stop", size: 0.4, price: 2500, sizeUsd: 1000, leverage: 10 }),
  ];
  const merged = mergeAccountWithIntents(
    { available: 100, used: 0, equity: 100, positions: [], orders: [] },
    intents,
    [],
  );
  assert.equal(merged.orders.length, 3);
  assert.equal(merged.available, 100);
  assert.equal(merged.used, 0);
});

test("Ed25519 SPKI verification matches canonical permit signatures", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spkiDer = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const raw32 = spkiDer.subarray(spkiDer.length - 32);
  assert.equal(raw32.length, 32);
  const msg = canonicalIntentPermitMessage("Owner111", "Delegate111", 1800000000000);
  const sig = sign(null, Buffer.from(msg, "utf8"), privateKey);
  const reconstructed = createPublicKey({
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw32]),
    format: "der",
    type: "spki",
  });
  assert.equal(verify(null, Buffer.from(msg, "utf8"), reconstructed, sig), true);
});
