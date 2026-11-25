import assert from "node:assert/strict";
import test from "node:test";
import { clampParams, decide, needsRequote, sample, MAX_SPREAD_BPS } from "./strategy.mjs";

const p = clampParams({});
const base = { mark: 100, index: 100, tick: 0.01, lot: 0.01, positionBase: 0, pnlUsd: 0, open: true, history: [], now: 1000 };

test("flat inventory quotes both sides evenly around mark", () => {
  const d = decide(base, p);
  assert.equal(d.action, "quote");
  assert.equal(d.bid.px, 99.92);
  assert.equal(d.ask.px, 100.08);
  assert.ok(Math.abs(d.bid.base * d.bid.px - 500) < 1);
  assert.ok(Math.abs(d.ask.base * d.ask.px - 500) < 1);
});

test("long inventory pulls the ask in and pushes the bid out, and shrinks the bid", () => {
  const d = decide({ ...base, positionBase: 10 }, p); // $1000 long of $2000 max
  assert.equal(d.action, "quote");
  assert.ok(100 - d.bid.px > 0.08, "bid further than flat");
  assert.ok(d.ask.px - 100 < 0.08, "ask closer than flat");
  const full = decide({ ...base, positionBase: 20 }, p);
  assert.equal(full.bid, null, "no more buying at the limit");
  assert.ok(full.ask);
});

test("prices round away from mark on tick and never cross", () => {
  const d = decide({ ...base, mark: 100.005, tick: 0.01 }, p);
  assert.ok(d.bid.px < 100.005 && d.ask.px > 100.005);
  assert.equal(Math.round(d.bid.px * 100), d.bid.px * 100);
});

test("stand down on a fast move, an oracle gap, a closed market; stop at the loss limit", () => {
  assert.equal(decide({ ...base, history: [{ t: 980, px: 99.2 }] }, p).action, "pause");
  assert.equal(decide({ ...base, history: [{ t: 900, px: 99.2 }] }, p).action, "quote", "old moves are forgotten");
  assert.equal(decide({ ...base, index: 101 }, p).action, "pause");
  assert.equal(decide({ ...base, open: false }, p).action, "pause");
  assert.equal(decide({ ...base, pnlUsd: -100 }, p).action, "stop");
  assert.equal(decide({ ...base, mark: 0 }, p).action, "pause");
});

test("parameters are clamped into the paid band and sane sizes", () => {
  const c = clampParams({ spreadBps: 500, sizeUsd: -5, maxLossUsd: "x" });
  assert.equal(c.spreadBps, MAX_SPREAD_BPS);
  assert.equal(c.sizeUsd, 10);
  assert.equal(c.maxLossUsd, 100);
});

test("young quotes rest unless they cross or leave the band; old ones follow drift", () => {
  const target = decide(base, p);
  const resting = { bid: { ...target.bid }, ask: { ...target.ask }, placedAt: 999 };
  assert.equal(needsRequote(resting, target, 100, p, 1000), false);
  assert.equal(needsRequote(resting, target, 99.9, p, 1000), true, "bid now above mark");
  const moved = decide({ ...base, mark: 100.2 }, p);
  assert.equal(needsRequote(resting, moved, 100.02, p, 1001), false, "too young to move for a small drift");
  assert.equal(needsRequote(resting, moved, 100.02, p, 1010), true);
  assert.equal(needsRequote(null, target, 100, p, 1000), true);
});

test("a sample needs both sides", () => {
  const t = decide(base, p);
  assert.equal(sample({ bid: t.bid, ask: null, placedAt: 0 }, 100, "SOL", 1000), null);
  const s = sample({ bid: t.bid, ask: t.ask, placedAt: 0 }, 100, "SOL", 1000);
  assert.equal(s.time, 960);
  assert.ok(s.bidUsd > 490 && s.askUsd > 490);
});
