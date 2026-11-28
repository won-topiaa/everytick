import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import test from "node:test";
import type { Pos, Resting } from "./account.ts";
import {
  canonicalIntentPermitMessage,
  intentToResting,
  isIntentOrderId,
  isRestingLimitPrice,
  makeIntentId,
  mergeAccountWithIntents,
  shouldTriggerExit,
  shouldTriggerIntent,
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
  // Missing book defaults safely to resting intent
  assert.equal(isRestingLimitPrice("long", 95, { mark: null }), true);
});

test("shouldTriggerIntent fires accurately on limit and stop bounds while ignoring outlier book ticks", () => {
  const buyLim = sampleIntent({ side: "long", kind: "limit", price: 90 });
  assert.equal(shouldTriggerIntent(buyLim, { mark: 91, ask: 90.2 }).triggered, false);
  assert.equal(shouldTriggerIntent(buyLim, { mark: 90.1, ask: 90 }).triggered, true);
  // Outlier ask >8% away from mark falls back to mark so thin-book glitches cannot prematurely fire
  assert.equal(shouldTriggerIntent(buyLim, { mark: 95, ask: 80 }).triggered, false);

  const sellLim = sampleIntent({ side: "short", kind: "limit", price: 100 });
  assert.equal(shouldTriggerIntent(sellLim, { mark: 99.5, bid: 99.8 }).triggered, false);
  assert.equal(shouldTriggerIntent(sellLim, { mark: 99.9, bid: 100 }).triggered, true);

  const buyStop = sampleIntent({ side: "long", kind: "stop", price: 102 });
  assert.equal(shouldTriggerIntent(buyStop, { mark: 101.9 }).triggered, false);
  assert.equal(shouldTriggerIntent(buyStop, { mark: 102.0 }).triggered, true);

  const sellStop = sampleIntent({ side: "short", kind: "stop", price: 88 });
  assert.equal(shouldTriggerIntent(sellStop, { mark: 88.1 }).triggered, false);
  assert.equal(shouldTriggerIntent(sellStop, { mark: 88.0 }).triggered, true);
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
