import { test } from "node:test";
import assert from "node:assert/strict";
import { bigOf, slotOf, tapeCell, tapeLook, tapeScene, tapeWords, type MineTx, type TapeTrade } from "./tape.ts";

const c = { slot: 1000, at: 0, slotMs: 400 };
const tr = (id: string, slot: number | null, time: number, seen: number, side: "buy" | "sell" = "buy", usd = 100): TapeTrade => ({ id, side, usd, slot, time, seen });
const fmt = (n: number) => String(n);

test("a trade goes in the block it landed in: its own slot when it has one, the block being made at its time otherwise", () => {
  assert.equal(slotOf(c, tr("a", 998, 0, 0)), 998);
  assert.equal(slotOf(c, tr("b", null, 1000, 0)), 1002);     // 1 s after slot 1000 began, with 400 ms slots
});

test("the scene: the newest blocks at the head, then only blocks with trades, empty runs folded with their count", () => {
  const L = tapeLook(320, 36), now = 1000;                   // slot 1002.5
  const s = tapeScene(c, now, 320, L, [tr("a", 990, 0, 0), tr("b", 990, 0, 0, "sell"), tr("c", 1002, 0, now - 50), tr("d", 950, 0, 0)], []);
  assert.equal(s.top, 1002);
  assert.deepEqual(s.blocks.map((b) => b.slot), [1002, 1001, 1000, 990, 950]);
  assert.ok(s.blocks[0].newest && Math.abs(s.blocks[0].x - L.head) < 1e-9);
  assert.ok(Math.abs(s.blocks[0].x - s.blocks[1].x - L.pitch) < 1e-9);   // live blocks side by side
  assert.deepEqual(s.gaps.map((g) => g.n), [9, 39]);                      // 991–999 and 951–989 folded
  const b990 = s.blocks.find((b) => b.slot === 990)!;
  assert.ok(s.gaps[0].x < s.blocks[2].x && s.gaps[0].x > b990.x + L.size);  // the fold sits between its neighbours
  assert.deepEqual(b990.cells.map((x) => x.side), ["buy", "sell"]);
  assert.equal(b990.cells[0].dy, 0);                         // heard of long ago: already in place
  assert.ok(s.blocks[0].cells[0].dy < 0);                     // heard of 50 ms ago: still falling
  const quiet = tapeScene(c, now, 320, L, [], []);
  assert.deepEqual(quiet.blocks.map((b) => b.slot), [1002, 1001, 1000]); assert.equal(quiet.gaps.length, 0);
  const many = tapeScene(c, now, 320, L, Array.from({ length: 20 }, (_, i) => tr("m" + i, 1001, 0, 0)), []);
  const full = many.blocks.find((b) => b.slot === 1001)!;
  assert.equal(full.cells.length, 16); assert.equal(full.more, 4);
  assert.ok(tapeCell(0, L).y > tapeCell(L.grid, L).y);       // the first trades sit on the floor
  const busy = tapeScene(c, now, 320, L, Array.from({ length: 400 }, (_, i) => tr("z" + i, 1002 - i, 0, 0)), []);
  assert.ok(busy.blocks.every((b) => b.x + L.size >= -L.pitch)); assert.equal(busy.gaps.length, 0);
});

test("your order: beside the head while on its way, ringed in its block once landed, gone from beside the head when stale", () => {
  const L = tapeLook(320, 30), now = 1000;
  const sending: MineTx = { sig: "x", phase: "sending", sentAt: now - 100, at: now - 100 };
  const s = tapeScene(c, now, 320, L, [], [sending]);
  assert.equal(s.waiting?.sig, "x"); assert.ok(s.waitX > s.blocks[0].x);
  const landed: MineTx = { sig: "x", phase: "landed", sentAt: now - 600, slot: 1001, ms: 512, at: now };
  const t = tapeScene(c, now, 320, L, [], [landed]);
  assert.equal(t.waiting, null); assert.equal(t.blocks.find((b) => b.slot === 1001)!.mine?.sig, "x");
  const old = tapeScene(c, now, 320, L, [], [{ ...landed, slot: 900 }]);
  assert.equal(old.blocks.find((b) => b.slot === 900)!.mine?.sig, "x");     // your block stays in view though nothing else traded
  assert.equal(tapeScene(c, now + 60_000, 320, L, [], [sending]).waiting, null);
});

test("the line under the tape tells your order's story while it is fresh, the market's otherwise", () => {
  const now = 1000;
  assert.match(tapeWords([{ sig: "x", phase: "sending", sentAt: now, at: now }], [], c, now, fmt), /on its way/);
  assert.equal(tapeWords([{ sig: "x", phase: "landed", sentAt: 0, slot: 1001, ms: 512.4, at: now }], [], c, now, fmt), "Your order landed in block 1001, 512 ms after you signed.");
  assert.equal(tapeWords([{ sig: "x", phase: "confirmed", sentAt: 0, slot: 1001, ms: 900, at: now }], [], c, now, fmt), "Your order is in block 1001, 900 ms after you signed, confirmed.");
  assert.equal(tapeWords([{ sig: "x", phase: "landed", sentAt: 0, slot: 1001, ms: 1, at: now - 30_000 }], [tr("a", 1001, 0, 0), tr("b", 990, 0, 0), tr("old", 800, 0, 0)], c, now, fmt), "2 trades in the last minute");
  assert.equal(tapeWords([], [], c, now, fmt), "No trades in the last minute");
  assert.equal(bigOf([1, 2, 3]), Infinity); assert.equal(bigOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 10);
});
