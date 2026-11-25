import test from "node:test";
import assert from "node:assert/strict";
import { ago, fundingSignals, liqSignals, newsSignals, optionSignals, rank, releaseSignals, score, whaleSignals, type Signal } from "./model.ts";

const fmt = (p: number) => p.toFixed(2), NOW = 1_800_000_000_000, MIN = 60_000;

test("liquidations: one event a side, from the positions within reach of the mark", () => {
  const pos = [
    { side: "long" as const, notional: 2_000_000, liq: 98.4 }, { side: "long" as const, notional: 800_000, liq: 96 },
    { side: "long" as const, notional: 5_000_000, liq: 80 },                      // 20% away: not in reach
    { side: "short" as const, notional: 1_700_000, liq: 103 }, { side: "short" as const, notional: 9, liq: null },
  ];
  const s = liqSignals("SOL", pos, 100, fmt);
  assert.deepEqual(s.map((x) => x.id), ["liq:SOL:long", "liq:SOL:short"]);
  assert.equal(s[0].text, "$2.8M of longs liquidate within 5.0% below; the nearest at 98.40 (1.6% away)");
  assert.equal(s[1].text, "$1.7M of shorts liquidate within 5.0% above; the nearest at 103.00 (3.0% away)");
  assert.equal(s[0].price, 98.4);
  assert.ok(s[0].weight > s[1].weight, "more dollars and nearer weighs more");
  assert.deepEqual(liqSignals("SOL", pos, null, fmt), []);
  assert.deepEqual(liqSignals("SOL", [{ side: "long", notional: 1, liq: 80 }], 100, fmt), []);
});

test("whales: what tracked accounts did lately, over the threshold, said as it happened", () => {
  const ev = [
    { id: "a", time: (NOW - 5 * MIN) / 1000, kind: "open" as const, short: "4Yi7…3HqT", symbol: "SOL", side: "long" as const, notional: 1_900_000, delta: 1_900_000 },
    { id: "b", time: (NOW - 10 * MIN) / 1000, kind: "reduce" as const, short: "9WzD…AWWM", symbol: "SOL", side: "short" as const, notional: 3_000_000, delta: -600_000 },
    { id: "c", time: (NOW - 10 * MIN) / 1000, kind: "add" as const, short: "x", symbol: "SOL", side: "long" as const, notional: 400_000, delta: 20_000 },   // under the threshold
    { id: "d", time: (NOW - 3 * 60 * MIN) / 1000, kind: "open" as const, short: "y", symbol: "SOL", side: "long" as const, notional: 9_000_000, delta: 9_000_000 },   // too long ago
  ];
  const s = whaleSignals(ev, NOW, 250_000);
  assert.deepEqual(s.map((x) => x.text), ["4Yi7…3HqT opened a $1.9M long", "9WzD…AWWM cut a short by $600K"]);
  assert.equal(s[0].time, NOW - 5 * MIN);
  assert.ok(s[0].weight > s[1].weight);
});

test("releases: due within a day, or out within the hour; a first-tier figure outweighs a third-tier one", () => {
  const ind = [
    { id: "cpi", name: "CPI", tier: 1, next: (NOW + 30 * MIN) / 1000 },
    { id: "ppi", name: "PPI", tier: 3, next: (NOW + 30 * MIN) / 1000 },
    { id: "gdp", name: "GDP", tier: 1, next: (NOW + 5 * 24 * 60 * MIN) / 1000, past: [{ time: (NOW - 12 * MIN) / 1000 }] },
    { id: "pce", name: "PCE", tier: 1, next: null, past: [{ time: (NOW - 3 * 60 * MIN) / 1000 }] },
  ];
  const s = releaseSignals(ind, NOW);
  // the line says what; the block prints when beside it ("in 30 min", "12 min ago")
  assert.deepEqual(s.map((x) => [x.text, x.time]), [["CPI is due", NOW + 30 * MIN], ["PPI is due", NOW + 30 * MIN], ["GDP came out", NOW - 12 * MIN]]);
  assert.ok(s[0].weight > s[1].weight);
  // the same figure a day out weighs less than half an hour out
  const far = releaseSignals([{ id: "cpi", name: "CPI", tier: 1, next: (NOW + 20 * 60 * MIN) / 1000 }], NOW)[0];
  assert.ok(far.weight < s[0].weight);
});

test("options: only when the mark is beside a wall or the flip", () => {
  const lv = { callWall: 105, putWall: 95, flip: 100.5 };
  assert.deepEqual(optionSignals("BTC", lv, 100, fmt).map((x) => x.text), ["0.5% below the gamma flip (100.50)"]);
  assert.deepEqual(optionSignals("BTC", lv, 104.6, fmt).map((x) => x.text), ["0.4% below the call wall (105.00)"]);
  assert.deepEqual(optionSignals("BTC", lv, 90, fmt), []);
  assert.deepEqual(optionSignals("BTC", null, 100, fmt), []);
  assert.deepEqual(optionSignals("BTC", { callWall: null, putWall: null, flip: null }, 100, fmt), []);
});

test("news and funding", () => {
  const n = newsSignals("SOL", [{ title: "A", source: "X", time: (NOW - 10 * MIN) / 1000, url: "u1" }, { title: "B", source: "Y", time: NOW - 5 * 60 * MIN, url: "u2" }, { title: "C", source: "Z", time: (NOW + MIN) / 1000, url: "u3" }], NOW);
  assert.deepEqual(n.map((x) => x.text), ["A · X"]);
  // the rate is in percent, as printed everywhere; 0.01% is what the ticket calls high
  assert.deepEqual(fundingSignals("SOL", 0.00125), []);
  assert.equal(fundingSignals("SOL", 0.0125)[0].text, "Funding +0.0125%: longs pay shorts");
  assert.equal(fundingSignals("SOL", -0.02)[0].text, "Funding −0.0200%: shorts pay longs");
  assert.deepEqual(fundingSignals("SOL", null), []);
});

test("one list: no event twice, what happened fades, what stands or is coming does not", () => {
  const mk = (id: string, weight: number, time: number): Signal => ({ id, kind: "news", symbol: "SOL", time, text: id, weight, block: "news" });
  const standing = mk("standing", 0.6, 0), fresh = mk("fresh", 0.6, NOW - MIN), old = mk("old", 0.9, NOW - 60 * MIN), coming = mk("coming", 0.7, NOW + 30 * MIN);
  assert.equal(score(standing, NOW), 0.6);
  assert.equal(score(coming, NOW), 0.7);
  assert.ok(Math.abs(score(mk("x", 1, NOW - 20 * MIN), NOW) - 0.5) < 1e-9, "half after twenty minutes");
  assert.deepEqual(rank([old, fresh, standing, coming, fresh], NOW).map((s) => s.id), ["coming", "standing", "fresh", "old"]);
  assert.equal(rank(Array.from({ length: 40 }, (_, i) => mk("n" + i, 0.5, NOW - i * MIN)), NOW).length, 24);
});

test("how long, in words", () => {
  assert.deepEqual([20_000, 5 * MIN, 59 * MIN, 90 * MIN, 30 * 60 * MIN].map(ago), ["now", "5 min", "59 min", "2 h", "1 d"]);
});
