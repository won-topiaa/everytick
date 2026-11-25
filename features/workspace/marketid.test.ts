import { test } from "node:test";
import assert from "node:assert/strict";
import { isToken, labelOf, mintIn, mintOf, perpOf, tokenId } from "./marketid.ts";

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

test("a group holds a perp by its symbol or a token by its mint", () => {
  assert.equal(isToken(tokenId(JUP)), true);
  assert.equal(mintOf(tokenId(JUP)), JUP);
  for (const perp of ["SOL", "NVDA", "kBONK", "tk", "tk:", "tk:short", "tk:" + JUP + "!"]) { assert.equal(isToken(perp), false, perp); assert.equal(mintOf(perp), null, perp); }
  assert.equal(isToken(undefined), false);
});

test("a mint in the address is a mint and nothing else", () => {
  assert.equal(mintIn(" " + JUP + " "), JUP);
  assert.equal(mintIn("SOL"), null);
  assert.equal(mintIn(JUP + "<script>"), null);
  assert.equal(mintIn(null), null);
});

test("a market's word: the symbol, the ticker, or a short mint until the ticker is known", () => {
  assert.equal(labelOf("SOL"), "SOL");
  assert.equal(labelOf(tokenId(JUP), { [JUP]: "JUP" }), "JUP");
  assert.equal(labelOf(tokenId(JUP)), "JUPy…DvCN");
});

test("what is only for perps gets a perp or nothing", () => {
  assert.equal(perpOf("SOL"), "SOL");
  assert.equal(perpOf(tokenId(JUP)), null);
  assert.equal(perpOf(null), null);
});
