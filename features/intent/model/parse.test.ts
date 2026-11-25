import { test } from "node:test";
import assert from "node:assert/strict";
import { intentWords, parseIntent, validIntent } from "./parse.ts";

const S = ["SOL", "BTC", "ETH", "NVDA", "HYPE", "JUP", "USDC"];
const read = (t: string) => parseIntent(t, S);

test("the spec's own sentence, in English and Korean", () => {
  const en = read("SOL 2x long without liquidation, 500 USDC")!;
  assert.deepEqual(en.intent, { exposure: { asset: "SOL", side: "long", leverage: 2 }, budget: { amount: 500, pay: "USDC" }, limits: { noLiquidation: true } });
  assert.deepEqual(en.missing, []);
  assert.equal(intentWords(en.intent), "SOL, long, 2×, no liquidation, 500 USDC");
  const ko = read("솔 2배 롱, 청산 없이 500달러")!;
  assert.deepEqual(ko.intent, en.intent);
});

test("dollars with a yield floor; delta-neutral funding; a short with a loss limit", () => {
  const usd = read("달러로 연 10% 이상 받고 싶어")!;
  assert.equal(usd.intent.exposure.asset, "USD"); assert.equal(usd.intent.limits.minYieldPct, 10);
  assert.deepEqual(usd.missing, ["budget"]);
  assert.equal(intentWords(usd.intent), "Dollars, earning at least 10% a year, amount not set");
  const neu = read("delta neutral, harvest funding with 2 SOL")!;
  assert.equal(neu.intent.exposure.side, "neutral"); assert.equal(neu.intent.exposure.asset, "SOL");
  assert.deepEqual(neu.intent.budget, { amount: 2, pay: "SOL" });
  const sh = read("short ETH 3x, max loss 5%, $1.5k")!;
  assert.deepEqual(sh.intent.exposure, { asset: "ETH", side: "short", leverage: 3 });
  assert.equal(sh.intent.limits.maxLossPct, 5); assert.deepEqual(sh.intent.budget, { amount: 1500, pay: "USDC" });
});

test("the dollar paid is not the asset held; 'earn 8%' is a yield floor", () => {
  assert.equal(read("buy 50 usdc of HYPE")!.intent.exposure.asset, "HYPE");
  const e = read("earn 8% on 1000 usdc")!;
  assert.equal(intentWords(e.intent), "Dollars, earning at least 8% a year, 1,000 USDC");
});

test("leverage over five is capped and said; listed symbols beat nicknames", () => {
  const r = read("long HYPE 10x 200 usdc")!;
  assert.equal(r.intent.exposure.leverage, 5); assert.equal(r.capped, true); assert.equal(r.intent.exposure.asset, "HYPE");
});

test("not an intent: questions, board changes, a lone ticker, and Korean words that only contain a nickname", () => {
  assert.equal(read("what is SOL funding?"), null);
  assert.equal(read("add a chart"), null);
  assert.equal(read("NVDA"), null);
  assert.equal(read("솔직히 잘 모르겠어"), null);
  assert.equal(read("이더넷 케이블"), null);
});

test("Scout's answer is held to the shape or dropped", () => {
  assert.deepEqual(validIntent({ exposure: { asset: "sol", side: "long", leverage: 2 }, budget: { amount: 100, pay: "USDC" }, limits: { noLiquidation: true } }, S),
    { exposure: { asset: "SOL", side: "long", leverage: 2 }, budget: { amount: 100, pay: "USDC" }, limits: { noLiquidation: true } });
  assert.equal(validIntent({ exposure: { asset: "DOGE", side: "long", leverage: 2 } }, S), null);
  assert.equal(validIntent({ exposure: { asset: "SOL", side: "long", leverage: 20 } }, S), null);
  assert.equal(validIntent({ exposure: { asset: "SOL", side: "up" } }, S), null);
  assert.equal(validIntent({ exposure: { asset: "SOL", side: "long" }, budget: { amount: -1, pay: "USDC" } }, S), null);
});
