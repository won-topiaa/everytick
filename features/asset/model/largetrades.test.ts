import test from "node:test";
import assert from "node:assert/strict";
import { largeSummary, largeThreshold, pickLarge, reach, type TradeIn } from "./largetrades.ts";

const T0 = 1_794_390_000_000;
const t = (id: string, min: number, usd: number, side: "buy" | "sell", wallet: string): TradeIn => ({ id, time: T0 + min * 60_000, quote: usd, side, wallet, price: 88, base: usd / 88 });
// a pre-IPO token: clips of about $200, with a few five-figure trades
const tape: TradeIn[] = [
  ...Array.from({ length: 60 }, (_, i) => t("s" + i, i, 150 + (i % 7) * 20, i % 2 ? "buy" : "sell", "small" + (i % 9))),
  t("a", 10, 25_000, "buy", "whaleA"), t("b", 20, 12_000, "buy", "whaleA"), t("c", 30, 40_000, "sell", "whaleB"),
  t("d", 40, 3_000, "sell", "whaleA"), t("e", 50, 2_400, "buy", "fish"),
];

test("large is ten times the usual trade, rounded up, never under $500", () => {
  assert.equal(largeThreshold([30, 35, 40]), 500);
  assert.equal(largeThreshold([200, 210, 190]), 2_500);
  assert.equal(largeThreshold([4_000]), 50_000);
  assert.equal(largeThreshold([]), 500);
  assert.equal(largeThreshold([1e9]), 250_000);
});
test("the large trades are listed newest first with what was bought and sold", () => {
  const l = pickLarge(tape);
  assert.equal(l.threshold, 2_500);
  assert.deepEqual(l.trades.map((x) => x.id), ["d", "c", "b", "a"]); // "e" is $2,400: under the line
  assert.equal(l.count, 4); assert.equal(l.buyUsd, 37_000); assert.equal(l.sellUsd, 43_000);
  assert.equal(l.seen, 65); assert.equal(l.from, T0);
});
test("wallets are ranked by how much they moved one way", () => {
  const l = pickLarge(tape);
  assert.deepEqual(l.wallets.map((w) => [w.wallet, w.netUsd, w.trades]), [["whaleB", -40_000, 1], ["whaleA", 34_000, 3]]);
});
test("a trade listed twice counts once; junk is ignored", () => {
  const l = pickLarge([...tape, tape[60], { ...tape[61], quote: NaN }, null as unknown as TradeIn, { ...tape[62], id: "z", side: "hold" as "buy" }]);
  assert.equal(l.count, 4); assert.equal(l.seen, 65);
  assert.deepEqual(pickLarge("nothing" as unknown as TradeIn[]).trades, []);
});
test("the summary says how many, how big, over how long, and which way", () => {
  const now = T0 + 3 * 3_600_000;
  assert.equal(largeSummary(pickLarge(tape), now), "4 trades of $2.5K or more in the last 3 h, evenly split between buys and sells.");
  assert.equal(largeSummary(pickLarge(tape.filter((x) => x.id !== "c")), now), "3 trades of $2.5K or more in the last 3 h, $34K more bought than sold.");
  assert.equal(largeSummary(pickLarge(tape.slice(0, 60)), now), "No trade of $2.5K or more in the last 3 h.");
  assert.equal(largeSummary(pickLarge([]), now), "No trades on record for this token yet.");
  assert.equal(reach(now - 14 * 60_000, now), "14 min"); assert.equal(reach(now - 3 * 86_400_000, now), "3 d");
});
