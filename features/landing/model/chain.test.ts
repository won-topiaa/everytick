import { test } from "node:test";
import assert from "node:assert/strict";
import { cellAt, cellsFor, drop, hash, look, marksFor, PER_LEADER, resync, scene, settle, slotAt } from "./chain.ts";

test("the clock runs on by itself, and a new reading pulls it gently, never backwards", () => {
  const c = { slot: 1000, at: 0, slotMs: 400 };
  assert.equal(slotAt(c, 4000), 1010);
  const read = { slot: 1012, at: 4000, slotMs: 400 };          // the chain is 2 slots ahead of the page
  const r = resync(c, read, 4000);
  assert.equal(slotAt(r, 4000), 1010);                          // nothing jumps now
  assert.ok(Math.abs(slotAt(r, 8000) - slotAt(read, 8000)) < 1e-9);   // and they agree 4 s later
  const behind = resync(c, { slot: 1008, at: 4000, slotMs: 400 }, 4000);
  assert.ok(slotAt(behind, 4400) > slotAt(behind, 4000));       // ahead of the chain: it slows, it does not go back
  assert.equal(resync(c, { slot: 5000, at: 4000, slotMs: 400 }, 4000).slot, 5000);   // far off: set outright
  assert.deepEqual(resync(null, read, 1), read);
});
test("a block drops and settles; figures ease in", () => {
  assert.equal(drop(0), 0); assert.equal(drop(520), 1); assert.ok(drop(60) > 0.5);
  assert.ok(Math.max(...[60, 120, 180, 240, 300, 360, 420, 480].map((m) => drop(m))) < 1.03);   // a soft overshoot, no bounce
  assert.equal(settle(0), 0); assert.equal(settle(1), 1); assert.equal(settle(2), 1);
});
test("marks stand for transactions: between 3 and the most a block shows", () => {
  assert.equal(marksFor(355, 9), 7); assert.equal(marksFor(10, 9), 3); assert.equal(marksFor(5000, 9), 9);
  assert.equal(hash(1, 2), hash(1, 2)); assert.ok(hash(1, 2) >= 0 && hash(1, 2) < 1);
});
test("the scene: a leader's four blocks stack in one column at the head; older columns one pitch apart to the left", () => {
  const L = look(1440, 150), c = { slot: 101, at: 0, slotMs: 400 }, s = scene(c, 400 * 0.5, 1440, L, 355);   // slot 101.5: leader window 100–103
  const now = s.filter((b) => b.slot >= 100);
  assert.deepEqual(now.map((b) => b.slot), [100, 101]);                      // only blocks that have arrived
  assert.ok(now.every((b) => b.x === now[0].x));                              // one column
  assert.ok(now[1].y < now[0].y && now[1].newest && !now[0].newest);          // the newer one on top
  const prev = s.find((b) => b.slot === 99)!;
  assert.ok(Math.abs(now[0].x - prev.x - L.pitch) < 1e-9);                     // the column before, one pitch left
  assert.ok(s.every((b) => b.x + L.size >= -L.pitch));
  assert.equal(s.filter((b) => Math.floor(b.slot / PER_LEADER) === 24).length, PER_LEADER);   // a full column of an older leader
  assert.equal(look(390, 100).size, 16); assert.equal(look(1440, 100).size, 24);
});
test("when a leader starts, the columns slide one place in a short ease, then hold still", () => {
  const L = look(1440, 150), c = { slot: 104, at: 0, slotMs: 400 };
  const x = (t: number) => scene(c, t, 1440, L, 355).find((b) => b.slot === 103)!.x;
  assert.ok(Math.abs(x(0) - L.head) < 1e-9);                                  // the last leader's column is still at the head
  assert.ok(Math.abs(x(420) - (L.head - L.pitch)) < 1e-9);                     // and one place left once the slide is done
  assert.equal(x(420), x(1200));                                              // no drift in between
});
test("a block fills with what it carried, row by row from its floor", () => {
  const L = look(1440, 150);
  assert.ok(cellsFor(5, 355, 5) >= 4 && cellsFor(5, 355, 5) <= 25); assert.equal(cellsFor(5, 0, 5), 0);
  const c = { slot: 10, at: 0, slotMs: 400 }, b = (t: number) => scene(c, t, 1440, L, 355).find((d) => d.slot === 10)!;
  assert.equal(b(0).lit, 0); assert.ok(b(300).lit > 0 && b(300).lit < b(300).cells); assert.equal(b(800).lit, b(800).cells);
  assert.ok(b(300).marks.length > 0); assert.equal(b(1200).marks.length, 0);   // marks fall in, then are gone
  assert.ok(cellAt(0, L).y > cellAt(L.grid, L).y);                             // the first row is the bottom one
});
