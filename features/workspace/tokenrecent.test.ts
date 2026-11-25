import { test } from "node:test";
import assert from "node:assert/strict";
import { KNOWN, offers, pushRecent, readRecent } from "./tokenrecent.ts";

const A = { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", icon: "https://x/jup.png" };
const B = { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK" };

test("a pick goes first, and a token is in the list once", () => {
  assert.deepEqual(pushRecent([], A), [A]);
  assert.deepEqual(pushRecent([A, B], B).map((t) => t.symbol), ["BONK", "JUP"]);
  assert.equal(pushRecent([A], { mint: "not a mint", symbol: "X" }).length, 1);
});

test("the list holds six", () => {
  let list = [] as typeof KNOWN;
  for (const t of [...KNOWN, A, B]) list = pushRecent(list, t);
  assert.equal(list.length, 6);
  assert.equal(list[0].symbol, "BONK");
});

test("what was stored is read safely", () => {
  assert.deepEqual(readRecent(null), []);
  assert.deepEqual(readRecent("{oops"), []);
  assert.deepEqual(readRecent('{"a":1}'), []);
  const got = readRecent(JSON.stringify([A, null, { mint: "bad", symbol: "X" }, A, { mint: B.mint, symbol: 5 }, B]));
  assert.deepEqual(got.map((t) => t.symbol), ["JUP", "BONK"]);
  assert.equal(got[0].icon, A.icon);
});

test("before anything is typed: the trader's own picks, then known names not among them", () => {
  const none = offers([]);
  assert.equal(none.recent.length, 0);
  assert.deepEqual(none.known.map((t) => t.symbol), ["SOL", "JUP", "BONK", "WIF", "JTO", "PYTH"]);
  const some = offers([A]);
  assert.deepEqual(some.recent, [A]);
  assert.ok(!some.known.some((t) => t.mint === A.mint));
  assert.equal(some.recent.length + some.known.length, 6);
});
