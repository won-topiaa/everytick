import { test } from "node:test";
import assert from "node:assert/strict";
import { moveOf, moveWords } from "./watch.ts";

const W = "Wallet1111111111111111111111111111111111111", P = "Pool11111111111111111111111111111111111111";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const tb = (owner: string, mint: string, raw: bigint, dec = 5) => ({ owner, mint, raw, dec });
const n = (pre: number[], post: number[], preTok: ReturnType<typeof tb>[], postTok: ReturnType<typeof tb>[]) => ({ sig: "s", slot: 1, time: 1000, keys: [W, P], signers: 1, fee: 5000, pre, post, preTok, postTok, rx: 1000 });

test("bought a token with SOL (the fee is not part of the price)", () => {
  const m = moveOf(n([10e9, 50e9], [7e9 - 5000, 53e9], [tb(W, BONK, 0n), tb(P, BONK, 10_000_000_00000n)], [tb(W, BONK, 1_200_000_00000n), tb(P, BONK, 8_800_000_00000n)]), W)!;
  assert.equal(m.kind, "bought"); assert.equal(m.mint, BONK); assert.equal(m.amount, 1_200_000); assert.equal(m.sol, -3);
  assert.equal(moveWords(m, "Ansem", () => "BONK", (v) => String(v)), "Ansem bought 1200000 BONK for 3 SOL");
});
test("sold a token for dollars", () => {
  const m = moveOf(n([1e9, 1e9], [1e9 - 5000, 1e9], [tb(W, BONK, 500n), tb(W, USDC, 0n, 6)], [tb(W, BONK, 0n), tb(W, USDC, 25_000_000n, 6)]), W)!;
  assert.equal(m.kind, "sold"); assert.equal(m.amount, 0.005); assert.equal(m.usd, 25); assert.equal(m.sol, 0);
});
test("a token for a token, a plain transfer, and nothing at all", () => {
  const s = moveOf(n([1e9, 1e9], [1e9 - 5000, 1e9], [tb(W, BONK, 1000n), tb(W, JUP, 0n, 6)], [tb(W, BONK, 0n), tb(W, JUP, 2_000_000n, 6)]), W)!;
  assert.equal(s.kind, "swapped"); assert.equal(s.mint, JUP); assert.equal(s.amount, 2); assert.deepEqual(s.other, { mint: BONK, amount: 0.01 });
  const r = moveOf(n([1e9, 1e9], [3e9 - 5000, 1e9], [], []), W)!;
  assert.equal(r.kind, "received"); assert.equal(r.sol, 2);
  assert.equal(moveOf(n([1e9, 1e9], [1e9 - 5000, 1e9], [], []), W), null);
});
