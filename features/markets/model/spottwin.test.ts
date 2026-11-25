import { test } from "node:test";
import assert from "node:assert/strict";
import { isTwin, pickTwin, wantsTwin } from "./spottwin.ts";

const jup = { id: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", isVerified: true, usdPrice: 0.42, liquidity: 4_000_000 };

test("a verified token with the perp's ticker, real liquidity and the perp's price is its twin", () => {
  assert.equal(isTwin(jup, "JUP", 0.421), true);
  assert.equal(pickTwin("JUP", 0.421, [jup])?.id, jup.id);
});

test("the ticker alone is not enough: unverified, thin, or priced like something else is refused", () => {
  assert.equal(isTwin({ ...jup, isVerified: false }, "JUP", 0.42), false, "not verified");
  assert.equal(isTwin({ ...jup, liquidity: 49_000 }, "JUP", 0.42), false, "thin");
  assert.equal(isTwin({ ...jup, usdPrice: 0.0004 }, "JUP", 0.42), false, "another asset wearing the ticker");
  assert.equal(isTwin({ ...jup, usdPrice: 0.44 }, "JUP", 0.42), false, "4.8% off the mark");
  assert.equal(isTwin({ ...jup, symbol: "JUPSOL" }, "JUP", 0.42), false, "a different ticker");
  assert.equal(isTwin(jup, "JUP", null), false, "no mark to compare against");
});

test("of several that pass, the most liquid; of none, nothing", () => {
  const thin = { ...jup, id: "thin", liquidity: 60_000 }, deep = { ...jup, id: "deep", liquidity: 9_000_000 }, fake = { ...jup, id: "fake", liquidity: 99_000_000, usdPrice: 3 };
  assert.equal(pickTwin("JUP", 0.42, [thin, fake, deep])?.id, "deep");
  assert.equal(pickTwin("JUP", 0.42, [fake]), null);
  assert.equal(pickTwin("JUP", 0.42, []), null);
});

test("SOL and the per-thousand perps have no twin", () => {
  assert.equal(wantsTwin("SOL"), false);
  assert.equal(wantsTwin("kBONK"), false);
  assert.equal(wantsTwin("kPEPE"), false);
  assert.equal(wantsTwin("JUP"), true);
  assert.equal(isTwin({ id: "x", symbol: "SOL", isVerified: true, usdPrice: 83, liquidity: 1e9 }, "SOL", 83), false);
});
