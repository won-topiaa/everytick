import { test } from "node:test";
import assert from "node:assert/strict";
import { due, left, pickTokens, prune, readCalls, standing, toSell, type Call } from "./easy.ts";

const call = (o: Partial<Call> = {}): Call => ({ id: "c1", wallet: "W", mint: "M", symbol: "BONK", icon: null, decimals: 5, stakeSol: 0.1, entryPrice: 0.00002, openedAt: 0, dueAt: 3_600_000, bought: "500000000", status: "open", buySig: "s", ...o });

test("only graduated memecoins that Scout clears and that can be sold an hour later are offered", () => {
  const ok = { kind: "meme", insidersPct: 8, bad: 0 };
  const base = { launchpad: "pump.fun", graduatedPool: "P", intel: ok, price: 0.006, liquidity: 400_000, vol1h: 80_000, risk: 20 };
  const rows = [
    { ...base, mint: "A", symbol: "GATO" },
    { ...base, mint: "B", symbol: "USDC", launchpad: null },
    { ...base, mint: "C", symbol: "THIN", liquidity: 20_000 },
    { ...base, mint: "D", symbol: "RUG", risk: 80 },
    { ...base, mint: "E", symbol: "NVDAx", launchpad: null },
    { ...base, mint: "F", symbol: "CURVE", graduatedPool: null },                         // still on its bonding curve
    { ...base, mint: "G", symbol: "INSIDE", intel: { kind: "meme", insidersPct: 20, bad: 0 } }, // insiders hold a fifth
    { ...base, mint: "H", symbol: "BAD", intel: { kind: "meme", insidersPct: 3, bad: 1 } },     // a bad sign at launch
    { ...base, mint: "I", symbol: "UNREAD", intel: null },                                    // Scout has not read it yet
    { ...base, mint: "J", symbol: "BONK", launchpad: null },                                  // an old meme by name
    { ...base, mint: "A", symbol: "GATO" },
  ];
  assert.deepEqual(pickTokens(rows).map((t) => t.mint), ["A", "J"]);
  assert.equal(pickTokens(rows)[0].insidersPct, 8);
});

test("a call is due once its time is up, and sells no more than it bought", () => {
  assert.deepEqual(due([call()], 3_599_999), []);
  assert.equal(due([call()], 3_600_000).length, 1);
  assert.equal(due([call({ status: "sold" })], 9e9).length, 0);
  assert.equal(toSell(call(), 900_000_000n), 500_000_000n); // tokens held before the call are not sold
  assert.equal(toSell(call(), 200_000_000n), 200_000_000n); // some were moved away: sell what is left
});

test("where a call stands: the move since it opened and what it is worth in SOL", () => {
  const s = standing(call(), 0.000025, 150);
  assert.ok(Math.abs(s.move! - 0.25) < 1e-12);
  assert.ok(Math.abs(s.worthSol! - (5000 * 0.000025) / 150) < 1e-12);
  assert.deepEqual(standing(call(), null, 150), { move: null, worthSol: null });
});

test("time left reads like a clock", () => {
  assert.equal(left(42 * 60_000 + 10_000), "42:10");
  assert.equal(left(3_903_000), "1:05:03");
  assert.equal(left(-5), "0:00");
});

test("kept calls are read back defensively; a sale cut off by a closed tab is tried again", () => {
  const kept = JSON.stringify([call({ status: "selling" }), { id: 1 }, call({ id: "c2", bought: "1e9" }), call({ id: "c3", status: "sold" })]);
  const r = readCalls(kept);
  assert.deepEqual(r.map((c) => c.id + ":" + c.status), ["c1:open", "c3:sold"]);
  assert.deepEqual(readCalls("not json"), []);
  assert.equal(prune([call({ status: "sold", dueAt: 0 })], 86_400_001).length, 0);
  assert.equal(prune([call({ status: "open", dueAt: 0 })], 86_400_001).length, 1);
});
