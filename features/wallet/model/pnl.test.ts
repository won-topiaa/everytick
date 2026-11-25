import test from "node:test";
import assert from "node:assert/strict";
import { SOL, USDC, answerOf, briefOf, deltasOf, fetchTx, realised, tradeOf, type Trade } from "./pnl.ts";

const T = "TokenMint1111111111111111111111111111111111", U = "TokenMint2222222222222222222222222222222222";
const sol100 = () => 100, tx = (deltas: [string, number][], time = 1000) => ({ sig: "s" + time, time, deltas: deltas.map(([mint, amount]) => ({ mint, amount })) });
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, a + " vs " + b);

test("a trade is one token against SOL or a stable coin; anything else is not guessed at", () => {
  assert.deepEqual(tradeOf(tx([[T, 1000], [SOL, -2]]), sol100), { sig: "s1000", time: 1000, mint: T, side: "buy", amount: 1000, quote: SOL, quoteAmount: 2, usd: 200 });
  assert.deepEqual(tradeOf(tx([[T, -400], [USDC, 90], [SOL, -0.00204]]), sol100), { sig: "s1000", time: 1000, mint: T, side: "sell", amount: 400, quote: USDC, quoteAmount: 90, usd: 90 });
  assert.equal(tradeOf(tx([[T, 1000]]), sol100), null, "a transfer in");
  assert.equal(tradeOf(tx([[T, 1000], [SOL, -0.002]]), sol100), null, "an airdrop that cost rent");
  assert.equal(tradeOf(tx([[T, -5], [U, 9]]), sol100), null, "token for token");
  assert.equal(tradeOf(tx([[SOL, -1], [USDC, 100]]), sol100), null, "SOL for dollars is not a token trade");
  assert.equal(tradeOf(tx([[T, 10], [SOL, 2]]), sol100), null, "both rose: not a purchase");
  assert.equal(tradeOf(tx([[T, 10], [SOL, -2]]), () => null)!.usd, null, "no SOL price at that time");
});

test("profit taken is by average cost, and only against a cost that is known", () => {
  const trades: Trade[] = [
    tradeOf(tx([[T, 1000], [SOL, -1]], 1), sol100)!,          // 1000 for $100
    tradeOf(tx([[T, 1000], [SOL, -3]], 2), sol100)!,          // 1000 for $300: average $0.20
    tradeOf(tx([[T, -500], [USDC, 250]], 3), sol100)!,        // sells 500 for $250: cost $100, profit $150
    tradeOf(tx([[T, -2500], [USDC, 500]], 4), sol100)!,       // sells 2500: only 1500 are known (cost $300), 1000 are not
  ];
  const p = realised(trades);
  const k = p.tokens[0];
  near(k.realisedUsd, 150 + (500 * 0.6 - 300));
  near(k.unmatchedUsd, 500 * 0.4);
  near(p.boughtUsd, 400); near(p.soldUsd, 750);
  assert.equal(k.held, 0); assert.equal(k.costUsd, 0);
  assert.deepEqual([p.trades, p.closed, p.wins, p.unpriced], [4, 1, 1, 0]);
});

test("a sale of something bought before the window has no profit figure; an unpriced trade is left out and counted", () => {
  const p = realised([tradeOf(tx([[T, -100], [USDC, 40]], 1), sol100)!, tradeOf(tx([[U, 10], [SOL, -1]], 2), () => null)!]);
  near(p.realisedUsd, 0); near(p.unmatchedUsd, 40);
  assert.deepEqual([p.trades, p.unpriced, p.closed], [1, 1, 0]);
});

test("losses count, and the order of the list does not matter", () => {
  const a = tradeOf(tx([[T, 100], [USDC, -100]], 1), sol100)!, b = tradeOf(tx([[T, -100], [USDC, 60]], 2), sol100)!;
  near(realised([b, a]).realisedUsd, -40);
  assert.equal(realised([b, a]).wins, 0);
});

test("the wallet's changes are read from the node's own answer", () => {
  const owner = "Owner11111111111111111111111111111111111111";
  const answer = { meta: { err: null, fee: 5000, preBalances: [2_000_000_000, 9], postBalances: [999_995_000, 9],
    preTokenBalances: [{ owner, mint: T, uiTokenAmount: { uiAmountString: "10" } }, { owner: "someone", mint: T, uiTokenAmount: { uiAmountString: "500" } }],
    postTokenBalances: [{ owner, mint: T, uiTokenAmount: { uiAmountString: "1010" } }, { owner: "someone", mint: T, uiTokenAmount: { uiAmountString: "0" } }] },
    transaction: { message: { accountKeys: [{ pubkey: owner }, { pubkey: "x" }] } } };
  assert.deepEqual(deltasOf(owner, answer), [{ mint: SOL, amount: -1 }, { mint: T, amount: 1000 }]);
  assert.equal(deltasOf(owner, { ...answer, meta: { ...answer.meta, err: { InstructionError: [] } } }), null);
  assert.equal(deltasOf(owner, null), null);
  // the wallet did not pay the fee: nothing is added back
  const second = { ...answer, transaction: { message: { accountKeys: ["payer", owner] } }, meta: { ...answer.meta, preBalances: [5, 1_000_000_000], postBalances: [5, 3_000_000_000] } };
  assert.deepEqual(deltasOf(owner, second)![0], { mint: SOL, amount: 2 });
});

test("a transaction the node no longer keeps is not a failure to retry", () => {
  const now = 1_800_000_000_000;
  assert.equal(answerOf({ meta: {} }, 1, now), "read");
  assert.equal(answerOf(null, now / 1000 - 3600, now), "beyond");
  assert.equal(answerOf(null, null, now), "beyond");
  assert.equal(answerOf(null, now / 1000 - 30, now), "again");
});

test("a transaction is taken from our node when it has it, and from the history lanes whenever it does not", async () => {
  const now = 1_800_000_000_000, old = now / 1000 - 6 * 3600, young = now / 1000 - 20;
  const asked: string[] = [];
  const near = (has: boolean | "fails") => async (sig: string) => { asked.push("near " + sig); if (has === "fails") throw new Error("node down"); return has ? { meta: {}, from: "near" } : null; };
  const far = (has: boolean) => async (sig: string) => { asked.push("far " + sig); return has ? { meta: {}, from: "far" } : null; };
  // our node has it: the history lanes are not asked (their calls are metered)
  assert.deepEqual(await fetchTx("a", old, now, near(true), far(true)), { tx: { meta: {}, from: "near" }, via: "near" });
  assert.deepEqual(asked, ["near a"]);
  // our node no longer keeps it
  asked.length = 0;
  assert.deepEqual(await fetchTx("b", old, now, near(false), far(true)), { tx: { meta: {}, from: "far" }, via: "far" });
  assert.deepEqual(asked, ["near b", "far b"]);
  // our node has not caught up to a transaction of twenty seconds ago: the lanes that listed it have it
  asked.length = 0;
  assert.deepEqual(await fetchTx("c", young, now, near(false), far(true)), { tx: { meta: {}, from: "far" }, via: "far" });
  assert.deepEqual(asked, ["near c", "far c"]);
  // our node fails: the lanes are asked instead of giving up
  assert.deepEqual(await fetchTx("d", old, now, near("fails"), far(true)), { tx: { meta: {}, from: "far" }, via: "far" });
  // nobody has it: an old one is gone, a young one is asked for again on the next look
  assert.equal(await fetchTx("e", old, now, near(false), far(false)), "beyond");
  assert.equal(await fetchTx("f", young, now, near(false), far(false)), "again");
  // no second place to ask: as our node says, and its failure is the caller's to retry
  assert.equal(await fetchTx("g", old, now, near(false), null), "beyond");
  assert.equal(await fetchTx("h", young, now, near(false), null), "again");
  await assert.rejects(fetchTx("i", old, now, near("fails"), null));
});

test("a followed wallet at a glance: its last trade, its profit, when it last moved; nothing for one never looked up", () => {
  const t = (sig: string, time: number, side: "buy" | "sell", usd: number): Trade => ({ sig, time, mint: "M", side, amount: 100, quote: USDC, quoteAmount: usd, usd });
  assert.deepEqual(briefOf("W", null), { owner: "W", known: false, read: 0, trades: 0, realisedUsd: 0, lastAt: null, last: null });
  const b = briefOf("W", [{ time: 100, trade: t("a", 100, "buy", 50) }, { time: 300, trade: t("b", 300, "sell", 80) }, { time: 400, trade: null }]);
  assert.equal(b.known, true); assert.equal(b.read, 3); assert.equal(b.trades, 2);
  assert.equal(b.realisedUsd, 30);
  assert.equal(b.lastAt, 400);                              // it moved last at 400 (not a trade)
  assert.deepEqual(b.last, { mint: "M", side: "sell", usd: 80, time: 300 });
  // looked up, and it has done nothing we count as a trade
  assert.deepEqual(briefOf("W", [{ time: 5, trade: null }]), { owner: "W", known: true, read: 1, trades: 0, realisedUsd: 0, lastAt: 5, last: null });
});
