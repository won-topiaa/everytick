import test from "node:test";
import assert from "node:assert/strict";
import { amountText, apyText, fromSf, refuseLend, refuseLendTx, KAMINO_PROGRAMS } from "./lend.ts";

const W = "97u89o2Kafqh6StNvrHBUJNvuATAQJZP7FeQCKfuUEy3", R = "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59";
test("a request is refused in words until it is whole", () => {
  assert.equal(refuseLend({ kind: "reserve", id: R, action: "borrow", amount: 1, wallet: W }), null);
  assert.match(refuseLend({ kind: "vault", id: R, action: "borrow", amount: 1, wallet: W })!, /vault/);
  assert.match(refuseLend({ kind: "reserve", id: R, action: "deposit", amount: 0, wallet: W })!, /amount/);
  assert.match(refuseLend({ kind: "reserve", id: R, action: "deposit", amount: 1, wallet: "" })!, /wallet/);
  assert.match(refuseLend({ kind: "reserve", id: "x", action: "deposit", amount: 1, wallet: W })!, /Pick/);
});
test("amounts go out as plain decimals", () => {
  assert.equal(amountText(1), "1");
  assert.equal(amountText(0.0000001), "0.0000001");
  assert.equal(amountText(1.5, 6), "1.5");
  assert.equal(amountText(1e-7, 6), "0");
  assert.equal(amountText(123456789.123456789, 9).startsWith("123456789.1234"), true);
});
test("rates read as percentages", () => {
  assert.equal(apyText(0.0421), "4.21%");
  assert.equal(apyText(0), "0%");
  assert.equal(apyText(0.00001), "<0.01%");
  assert.equal(apyText(null), "—");
});
test("only a transaction the wallet alone pays for, calling programs we expect, is passed on", () => {
  assert.equal(refuseLendTx(W, W, 1, ["ComputeBudget111111111111111111111111111111", KAMINO_PROGRAMS[0]]), null);
  assert.match(refuseLendTx(W, R, 1, [KAMINO_PROGRAMS[0]])!, /not paid/);
  assert.match(refuseLendTx(W, W, 2, [KAMINO_PROGRAMS[0]])!, /signature/);
  assert.match(refuseLendTx(W, W, 1, ["JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"])!, /do not expect/);
  assert.match(refuseLendTx(W, W, 1, [])!, /empty/);
});
test("fixed-point money", () => {
  assert.equal(fromSf((1n << 60n).toString()), 1);
  assert.equal(Math.round(fromSf((25n * (1n << 60n) / 10n).toString()) * 100) / 100, 2.5);
  assert.equal(fromSf("junk"), 0);
});
test("Jupiter Lend and stake pools: the words, the rates, the units", async () => {
  const { actionLabel, bpsRate, baseUnits, isStakeMint, STAKE_POOLS, JUP_LEND_PROGRAMS } = await import("./lend.ts");
  assert.equal(actionLabel("stake", "deposit"), "Stake"); assert.equal(actionLabel("stake", "withdraw"), "Unstake");
  assert.equal(actionLabel("jup", "deposit"), "Deposit"); assert.equal(actionLabel("reserve", "deposit"), "Supply");
  assert.equal(refuseLend({ kind: "jup", id: R, action: "deposit", amount: 1, wallet: W }), null);
  assert.match(refuseLend({ kind: "stake", id: R, action: "borrow", amount: 1, wallet: W })!, /stake pool/);
  assert.equal(bpsRate("378"), 0.0378); assert.equal(bpsRate("x"), 0);
  assert.equal(baseUnits(1.5, 6), "1500000"); assert.equal(baseUnits(0.1, 9), "100000000"); assert.equal(baseUnits(2, 0), "2");
  assert.ok(isStakeMint("J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn")); assert.ok(!isStakeMint(W));
  assert.equal(new Set(STAKE_POOLS.map((p) => p.mint)).size, STAKE_POOLS.length);
  assert.equal(refuseLendTx(W, W, 1, [JUP_LEND_PROGRAMS[0]], JUP_LEND_PROGRAMS), null);
  assert.match(refuseLendTx(W, W, 1, [JUP_LEND_PROGRAMS[0]])!, /do not expect/);   // not on Kamino's list
});
test("a curated vault's withdrawal wait, in words", async () => {
  const { waitWords, ACTIONS } = await import("./lend.ts");
  assert.equal(waitWords({ withdrawal: "cooldown", delaySecs: 86400 }), "waits 1 day before it can be claimed");
  assert.equal(waitWords({ withdrawal: "cooldown", delaySecs: 7200 }), "waits 2 hours before it can be claimed");
  assert.match(waitWords({ withdrawal: "queued", delaySecs: 0 }), /queue/);
  assert.deepEqual(ACTIONS.jvault, ["deposit", "withdraw"]);
});
