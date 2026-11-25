import test from "node:test";
import assert from "node:assert/strict";
import { chaseStart, chaseStep, scalePlan, seeded, swarmPlan, toTick, type ChaseSpec, type ChaseState } from "./algos.ts";

const spec: ChaseSpec = { side: "long", size: 2, maxMove: 0.01, timeoutMs: 600_000, minGapMs: 1000 };
const snap = (now: number, bid: number | null, ask: number | null, order: { price: number; remaining: number } | null = null) => ({ now, bid, ask, tick: 0.01, order });

test("chase: joins the bid, waits to see its order, then follows the bid up", () => {
  let st: ChaseState = chaseStart(1000);
  let r = chaseStep(spec, st, snap(1000, 82.5, 82.52));
  assert.deepEqual(r.action, { type: "place", price: 82.5, size: 2 });
  st = r.state; assert.equal(st.phase, "placing");
  r = chaseStep(spec, st, snap(1500, 82.5, 82.52));                       // not in the account yet
  assert.equal(r.action, null); assert.equal(r.state.phase, "placing");
  r = chaseStep(spec, r.state, snap(2000, 82.5, 82.52, { price: 82.5, remaining: 2 }));
  assert.equal(r.state.phase, "working"); st = r.state;
  r = chaseStep(spec, st, snap(3500, 82.56, 82.58, { price: 82.5, remaining: 2 }));
  assert.deepEqual(r.action, { type: "move", from: 82.5, price: 82.56, size: 2 });
  assert.equal(r.state.replaces, 1);
});

test("chase: does not move when the market comes to it, or faster than its minimum gap", () => {
  let st: ChaseState = { ...chaseStart(0), phase: "working", price: 82.5, startRef: 82.5, lastActionAt: 5000 };
  assert.equal(chaseStep(spec, st, snap(9000, 82.5, 82.51, { price: 82.5, remaining: 2 })).action, null);   // we are the bid
  assert.equal(chaseStep(spec, st, snap(9000, 82.4, 82.5, { price: 82.5, remaining: 2 })).action, null);    // would be a step down
  st = { ...st, lastActionAt: 8500 };
  assert.equal(chaseStep(spec, st, snap(9000, 82.6, 82.62, { price: 82.5, remaining: 2 })).action, null);   // too soon
});

test("chase: a short follows the ask down", () => {
  const s: ChaseSpec = { ...spec, side: "short" };
  const st: ChaseState = { ...chaseStart(0), phase: "working", price: 82.6, startRef: 82.6, lastActionAt: 0 };
  assert.deepEqual(chaseStep(s, st, snap(5000, 82.5, 82.55, { price: 82.6, remaining: 1.5 })).action, { type: "move", from: 82.6, price: 82.55, size: 1.5 });
});

test("chase: partial fills are counted, a vanished order ends it as filled", () => {
  const st: ChaseState = { ...chaseStart(0), phase: "working", price: 82.5, startRef: 82.5, lastActionAt: 0 };
  assert.equal(chaseStep(spec, st, snap(5000, 82.5, 82.52, { price: 82.5, remaining: 0.5 })).state.filled, 1.5);
  const r = chaseStep(spec, st, snap(5000, 82.5, 82.52, null));
  assert.equal(r.state.phase, "done"); assert.equal(r.state.outcome, "filled"); assert.equal(r.action, null);
});

test("chase: stops and cancels when the market ran too far or time is up", () => {
  const st: ChaseState = { ...chaseStart(0), phase: "working", price: 82.5, startRef: 82.5, lastActionAt: 0 };
  let r = chaseStep(spec, st, snap(5000, 83.5, 83.52, { price: 82.5, remaining: 2 }));      // +1.2 %
  assert.equal(r.state.outcome, "too-far"); assert.deepEqual(r.action, { type: "cancel", price: 82.5 });
  r = chaseStep(spec, st, snap(700_000, 82.5, 82.52, { price: 82.5, remaining: 2 }));
  assert.equal(r.state.outcome, "timeout"); assert.deepEqual(r.action, { type: "cancel", price: 82.5 });
});

test("chase: an order that never appears is tried again from the current touch", () => {
  const st: ChaseState = { ...chaseStart(0), phase: "placing", price: 82.5, startRef: 82.5, lastActionAt: 1000 };
  let r = chaseStep(spec, st, snap(11_000, 82.7, 82.72));
  assert.equal(r.state.phase, "idle"); assert.equal(r.action, null);
  r = chaseStep(spec, r.state, snap(12_500, 82.7, 82.72));
  assert.deepEqual(r.action, { type: "place", price: 82.7, size: 2 });
});

test("swarm: sizes add up exactly, prices stay inside the band on the tick, times inside the window", () => {
  const plan = swarmPlan({ total: 10, from: 82, to: 81, count: 15, durationMs: 600_000, tick: 0.01, lotDp: 2 }, seeded(7));
  assert.ok(plan.length >= 10 && plan.length <= 15);
  assert.equal(Number(plan.reduce((s, o) => s + o.size, 0).toFixed(2)), 10);
  for (const o of plan) { assert.ok(o.price >= 81 && o.price <= 82); assert.equal(toTick(o.price, 0.01), o.price); assert.ok(o.at >= 0 && o.at < 600_000); assert.ok(o.size > 0); }
  assert.deepEqual(plan.map((o) => o.at), plan.map((o) => o.at).slice().sort((a, b) => a - b));
  assert.ok(new Set(plan.map((o) => o.size)).size > 3, "sizes should differ");
});

test("scale: a ladder between two prices whose sizes add up, tilted when asked", () => {
  const flat = scalePlan({ total: 1, from: 80, to: 82, count: 5, tick: 0.1, lotDp: 3 });
  assert.deepEqual(flat.map((o) => o.price), [80, 80.5, 81, 81.5, 82]);
  assert.equal(Number(flat.reduce((s, o) => s + o.size, 0).toFixed(3)), 1);
  const far = scalePlan({ total: 3, from: 80, to: 82, count: 3, tick: 0.1, lotDp: 3, tilt: "far" });
  assert.ok(far[2].size > far[0].size);
  assert.equal(Number(far.reduce((s, o) => s + o.size, 0).toFixed(3)), 3);
});
