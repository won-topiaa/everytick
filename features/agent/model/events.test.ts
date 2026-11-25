import { test } from "node:test";
import assert from "node:assert/strict";
import { wake, type PosLite } from "./events.ts";

const P = (size: number, mark: number, liq: number | null, side: "long" | "short" = "long"): PosLite => ({ symbol: "SOL", side, size, mark, liq });
const none = { held: false, hyUsd: null };

test("the first look is a baseline; a fill after it is news", () => {
  const a = wake(null, [P(2, 100, 60)], none, 0);
  assert.equal(a.events.length, 0);
  const b = wake(a.next, [P(3, 100, 60)], none, 1);
  assert.deepEqual(b.events.map((e) => e.title), ["SOL long grew"]);
  const c = wake(b.next, [], none, 2);
  assert.deepEqual(c.events.map((e) => e.title), ["SOL long closed"]);
});

test("liquidation: near once, close once, and quiet until it moves away past the re-arm line", () => {
  let s = wake(null, [P(2, 100, 80)], none, 0).next;               // 20% away
  let r = wake(s, [P(2, 100, 91)], none, 1);                          // 9%: near
  assert.equal(r.events[0].kind, "liq"); assert.equal(r.events[0].urgent, false); s = r.next;
  r = wake(s, [P(2, 100, 91.5)], none, 2); assert.equal(r.events.length, 0); s = r.next;   // still near: quiet
  r = wake(s, [P(2, 100, 96)], none, 3); assert.equal(r.events[0].urgent, true); s = r.next; // 4%: close
  r = wake(s, [P(2, 100, 89)], none, 4); assert.equal(r.events.length, 0); s = r.next;       // 11%: not re-armed
  r = wake(s, [P(2, 100, 85)], none, 5); assert.equal(r.events.length, 0); s = r.next;       // 15%: re-armed
  r = wake(s, [P(2, 100, 91)], none, 6); assert.equal(r.events.length, 1);
});

test("the peg speaks only to a wallet holding Hylo, once until it is back", () => {
  let s = wake(null, [], { held: true, hyUsd: 1 }, 0).next;
  let r = wake(s, [], { held: true, hyUsd: 0.99 }, 1); assert.equal(r.events[0].kind, "peg"); s = r.next;
  r = wake(s, [], { held: true, hyUsd: 0.991 }, 2); assert.equal(r.events.length, 0); s = r.next;
  r = wake(s, [], { held: true, hyUsd: 0.999 }, 3); s = r.next;
  r = wake(s, [], { held: true, hyUsd: 0.99 }, 4); assert.equal(r.events.length, 1);
  assert.equal(wake(null, [], { held: false, hyUsd: 0.9 }, 0).events.length, 0);
});

test("a cross and an isolated position on one side add; a size reached again later is news again", () => {
  const p = (size: number) => ({ symbol: "SOL", side: "long" as const, size, mark: 100, liq: 50 });
  const a = wake(null, [p(1), p(2)], { held: false, hyUsd: null }, 1000);
  assert.equal(a.next.positions["SOL:long"].size, 3);
  const closed1 = wake(a.next, [], { held: false, hyUsd: null }, 2000);
  const reopened = wake(closed1.next, [p(3)], { held: false, hyUsd: null }, 3000);
  const closed2 = wake(reopened.next, [], { held: false, hyUsd: null }, 4000);
  assert.notEqual(closed1.events[0].key, closed2.events[0].key);
});
