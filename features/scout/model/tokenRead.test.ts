import { test } from "node:test";
import assert from "node:assert/strict";
import { tokenRead } from "./tokenRead.ts";
import { fundingFacts, plainRead } from "./read.ts";
import { isQuoteQuestion } from "./pulse.ts";

const empty = {symbol:"T",price:null,liquidity:null,change1h:null,vol1h:0,top10_pct:null,holders:null,mintRenounced:null,freezeRenounced:null,curve:null};
test("a metadata-only token cannot yield a numeric take", () => {
  assert.equal(tokenRead(empty, null), null);
  assert.match(tokenRead({...empty,liquidity:0}, null)!, /liquidity is \$0/);
  assert.doesNotMatch(tokenRead({...empty,holders:25}, null)!, /liquidity|volume|insider/i);
});
test("token analysis reports measured concentration and active authorities with language-specific wording", () => {
  const token = {...empty,change1h:-3.75,liquidity:148000,top10_pct:17.2,mintRenounced:false};
  assert.match(tokenRead(token, null)!, /issue more tokens/);
  assert.match(tokenRead(token, null, true)!, /상위 10개 주소가 공급량의 17.2%/);
});
test("interval funding retains Phoenix percentage units even when the interval is unknown", () => {
  assert.deepEqual(fundingFacts(.00125,3600), {fundingPct:.00125,fundingYearPct:10.95});
  assert.deepEqual(fundingFacts(0,null), {fundingPct:0,fundingYearPct:null});
  assert.deepEqual(fundingFacts(null,3600), {fundingPct:null,fundingYearPct:null});
  const f = {symbol:"SOL",mark:70,changePct:3,fundingPct:0};
  assert.match(plainRead(f as Parameters<typeof plainRead>[0], String, "ko"), /지급액이 없습니다/);
});
test("quote fallback handles Korean and English without answering unrelated requests as a perp quote", () => {
  for (const q of ["SOL 가격 얼마야?", "What is the price of SOL?", "SOL funding rate"]) assert.ok(isQuoteQuestion(q,"SOL"),q);
  for (const q of ["SOL vs BTC price", "SOL spot price", "SOL price last week", "SOL liquidation price"]) assert.equal(isQuoteQuestion(q,"SOL"),false,q);
});
