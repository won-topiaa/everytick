import { test } from "node:test";
import assert from "node:assert/strict";
import { ago, heldBadge, isRoom, refusePost, roomOf, shortWallet, tidy } from "./talk.ts";

test("a room is a token by its mint or a market by its symbol, and nothing else", () => {
  assert.equal(roomOf("token", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"), "t:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN");
  assert.equal(roomOf("market", " sol "), "m:SOL");
  assert.equal(roomOf("token", "nope"), null); assert.equal(roomOf("market", "SOL/USD"), null);
  assert.ok(isRoom("m:BTC")); assert.ok(!isRoom("x:BTC")); assert.ok(!isRoom("m:" + "A".repeat(16)));
});

test("a post is words only: links, addresses, handles and secret-word talk are refused before it goes up", () => {
  assert.equal(refusePost("Volume is picking up, holders keep growing."), null);
  assert.equal(refusePost("이거 졸업 각이다. 1시간 보고 판단"), null);
  assert.equal(refusePost("I sold 40% at 2x, keeping the rest"), null);           // a percentage is not a link
  assert.match(refusePost("buy at https://pump.example")!, /Links/);
  assert.match(refusePost("check moonx.fun now")!, /Links/);
  assert.match(refusePost("join t.me/gem")!, /Links/);
  assert.match(refusePost("CA: JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN")!, /Addresses/);
  assert.match(refusePost("dm me for alpha")!, /Handles/);
  assert.match(refusePost("follow @gemcaller")!, /Handles/);
  assert.match(refusePost("오픈채팅 들어와")!, /Handles/);
  assert.match(refusePost("send your seed phrase to verify")!, /secret words/);
  assert.match(refusePost("   ")!, /Write something/);
  assert.match(refusePost("a".repeat(501))!, /500/);
});

test("spacing is tidied the way a person meant it", () => {
  assert.equal(tidy("  hi​   there \r\n\n\n\nok  "), "hi there\n\nok");
});

test("a post reads: short wallet, holding badge, how long ago", () => {
  assert.equal(shortWallet("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"), "7xKX…gAsU");
  assert.equal(heldBadge(0.4), null); assert.equal(heldBadge(12.3), "Holds $12"); assert.equal(heldBadge(1234), "Holds $1.2K"); assert.equal(heldBadge(56_000), "Holds $56K"); assert.equal(heldBadge(2_300_000), "Holds $2.3M");
  assert.equal(ago(1000, 30_000), "just now"); assert.equal(ago(0, 4 * 60_000), "4m"); assert.equal(ago(0, 3 * 3_600_000), "3h");
});
