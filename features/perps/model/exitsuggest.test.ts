import assert from "node:assert/strict";
import { test } from "node:test";
import { atr, onTick, riskReward, stopIdeas, targetIdeas, type Bar } from "./exitsuggest.ts";

// The owner's request (29 Nov 2026): suggest a take-profit and a stop-loss for a long or a short, or work out the
// reward to risk. Bars 1 hour apart around 100, with a dip to 95 and a top at 106.
const bar = (i: number, low: number, high: number, close: number): Bar => ({ time: 1_800_000_000 + i * 3600, open: close, high, low, close });
const bars: Bar[] = Array.from({ length: 60 }, (_, i) => bar(i, 99, 101, 100));
bars[45] = bar(45, 95, 101, 100);   // the recent swing low (inside the last 20 closed bars)
bars[20] = bar(20, 99, 106, 100);   // the swing high (inside the last 50, outside the last 20)
bars[59] = bar(59, 90, 110, 100);   // the live bar never counts as a swing
const near = (a: number, b: number, what = "") => assert.ok(Math.abs(a - b) < 1e-9, `${what} ${a} != ${b}`);

test("ATR is Wilder's average true range; prices land on the market's tick", () => {
  const flat = Array.from({ length: 20 }, (_, i) => bar(i, 99, 101, 100));
  near(atr(flat)!, 2);
  assert.equal(atr(flat.slice(0, 14)), null, "too few bars");
  assert.equal(onTick(100.123456, 0.01), 100.12);
  assert.equal(onTick(59_123.7, 0.5), 59_123.5);
  assert.equal(onTick(1.234, undefined), 1.234);
});

test("stops: just past the recent swing (a quarter ATR beyond it) and 1.5 ATR away, nearest first, flagged past liquidation", () => {
  const a = atr(bars)!;
  const long = stopIdeas({ side: "long", entry: 100, bars, tick: 0.01 });
  assert.deepEqual(long.map(i => i.label).sort(), ["1.5 ATR", "Swing low"]);
  const swing = long.find(i => i.label === "Swing low")!, wide = long.find(i => i.label === "1.5 ATR")!;
  near(swing.price, onTick(95 - a * .25, 0.01));
  near(wide.price, onTick(100 - 1.5 * a, 0.01));
  assert.ok(Math.abs(long[0].move) <= Math.abs(long[1].move), "nearest first");
  const short = stopIdeas({ side: "short", entry: 100, bars, tick: 0.01 });
  assert.ok(short.every(i => i.price > 100 && i.move > 0), "a short's stops are above the entry");
  near(short.find(i => i.label === "Swing high")!.price, onTick(101 + a * .25, 0.01));
  // a long at 10x: liquidation near 90.5; a stop at 90 is past it
  const tight = stopIdeas({ side: "long", entry: 100, bars, liq: 96, tick: 0.01 });
  assert.ok(tight.find(i => i.label === "Swing low")!.pastLiq, "the swing stop (below 95) is past liquidation at 96");
  assert.deepEqual(stopIdeas({ side: "long", entry: 0, bars }), []);
});

test("targets: 1.5R, 2R and 3R from the stop's distance, and the swing on the other side with its R", () => {
  const long = targetIdeas({ side: "long", entry: 100, stop: 98, bars, tick: 0.01 });
  assert.deepEqual(long.map(i => [i.label, i.price, i.r]), [["1.5R", 103, 1.5], ["2R", 104, 2], ["3R", 106, 3], ["Swing high", 106, 3]]);
  const short = targetIdeas({ side: "short", entry: 100, stop: 102, bars, tick: 0.01 });
  assert.deepEqual(short.map(i => i.label), ["1.5R", "2R", "Swing low", "3R"], "nearest first: the swing sits between 2R and 3R");
  assert.deepEqual(short.filter(i => i.label.endsWith("R")).map(i => i.price), [97, 96, 94]);
  const low = short.find(i => i.label === "Swing low")!;
  assert.deepEqual([low.price, low.r], [95, 2.5]);
  near(low.move, -0.05);
  assert.deepEqual(targetIdeas({ side: "long", entry: 100, stop: 101, bars }), [], "a stop on the wrong side gives no targets");
});

test("reward to risk: R, dollars at risk and to win, share of the funds, wins needed to break even, liquidation first", () => {
  const rr = riskReward({ side: "long", entry: 100, sl: 98, tp: 104, base: 1.5, funds: 300 })!;
  assert.deepEqual([rr.rr, rr.risk, rr.reward, rr.riskOfFunds, rr.pastLiq], [2, 3, 6, 0.01, false]);
  near(rr.winsNeeded!, 1 / 3);
  // the owner's short from the screenshot: entry 59,181, TP 57,000, SL 60,000
  const short = riskReward({ side: "short", entry: 59_181, sl: 60_000, tp: 57_000, base: 0.0031, liq: 64_300 })!;
  near(short.rr!, (59_181 - 57_000) / (60_000 - 59_181));
  assert.equal(short.pastLiq, false);
  assert.equal(riskReward({ side: "short", entry: 59_181, sl: 65_000, liq: 64_300 })!.pastLiq, true);
  // a stop alone: risk without R
  assert.deepEqual(riskReward({ side: "long", entry: 100, sl: 95, base: 2 }), { rr: null, risk: 10, reward: null, riskOfFunds: null, winsNeeded: null, pastLiq: false });
  assert.equal(riskReward({ side: "long", entry: 100, sl: 101 }), null, "a long's stop above the entry");
});
