import { test } from "node:test";
import assert from "node:assert/strict";
import { KEEP_DAYS, decline, empty, note, readHabits, suggest, suggestAll, suggestionWords, type BoardNow, type HabitEvent, type Habits } from "./habits.ts";

const T0 = Date.parse("2026-11-14T03:00:00Z"), DAY = 86_400_000;
const board: BoardNow = { blocks: ["chart", "book", "order", "positions", "whales"], links: { a: "SOL", b: "BTC", c: "ETH", d: "HYPE" }, chartSec: 300, used: ["a"] };
const listed = ["SOL", "BTC", "ETH", "HYPE", "NVDA", "WIF"], kinds = ["chart", "book", "order", "positions", "whales", "liq", "signals", "read"];
const many = (h: Habits, e: HabitEvent, n: number, now = T0) => { for (let i = 0; i < n; i++) h = note(h, e, now); return h; };

test("nothing is proposed from nothing, or from a few uses", () => {
  assert.equal(suggest(empty(), board, listed, kinds, T0), null);
  assert.equal(suggest(many(empty(), { kind: "block", block: "liq" }, 4), board, listed, kinds, T0), null);
  assert.equal(suggest(many(empty(), { kind: "market", symbol: "NVDA" }, 5), board, listed, kinds, T0), null);
});

test("a block opened again and again that the board lacks is proposed; one it has is not", () => {
  const h = many(many(empty(), { kind: "block", block: "liq" }, 5), { kind: "block", block: "whales" }, 9);
  const s = suggest(h, board, listed, kinds, T0);
  assert.deepEqual(s, { key: "add:liq", do: "add", block: "liq", times: 5 });
  assert.match(suggestionWords(s!, () => "Liquidation map").why, /opened Liquidation map 5 times/);
  assert.equal(suggest(h, { ...board, blocks: [...board.blocks, "liq"] }, listed, kinds, T0), null);
});

test("a block this version does not have is never proposed", () => {
  const h = many(empty(), { kind: "block", block: "future" as never }, 9);
  assert.equal(suggest(h, board, listed, kinds, T0), null);
});

test("a market used a lot goes to a group no block follows, in place of the least used one", () => {
  let h = many(empty(), { kind: "market", symbol: "NVDA" }, 7);
  h = many(h, { kind: "market", symbol: "BTC" }, 3);
  h = many(h, { kind: "market", symbol: "ETH" }, 1);
  const s = suggest(h, board, listed, kinds, T0);
  assert.deepEqual(s, { key: "group:NVDA", do: "group", group: "d", symbol: "NVDA", was: "HYPE", times: 7 });
  assert.match(suggestionWords(s!, String).ask, /Star NVDA, so it is one press away at the top\?/);
  // a market already on a group, or one that is not listed, is not proposed
  assert.equal(suggest(many(empty(), { kind: "market", symbol: "BTC" }, 9), board, listed, kinds, T0), null);
  assert.equal(suggest(many(empty(), { kind: "market", symbol: "GONE" }, 9), board, listed, kinds, T0), null);
});

test("group A is never given away, and a group in use is only taken when its market is used less", () => {
  const busy: BoardNow = { ...board, used: ["a", "b", "c", "d"] };
  let h = many(empty(), { kind: "market", symbol: "NVDA" }, 6);
  for (const s of ["BTC", "ETH", "HYPE"]) h = many(h, { kind: "market", symbol: s }, 8);
  assert.equal(suggest(h, busy, listed, kinds, T0), null);
  h = many(empty(), { kind: "market", symbol: "NVDA" }, 6);
  const s = suggest(h, busy, listed, kinds, T0);
  assert.equal(s?.do === "group" && s.group !== "a", true);
});

test("a bar length chosen again and again becomes the chart's own, unless it already is", () => {
  const h = many(empty(), { kind: "bar", sec: 60 }, 6);
  assert.deepEqual(suggest(h, board, listed, kinds, T0), { key: "bar:60", do: "bar", sec: 60, times: 6 });
  assert.equal(suggest(h, { ...board, chartSec: 60 }, listed, kinds, T0), null);
  assert.equal(suggest(h, { ...board, chartSec: null }, listed, kinds, T0), null);
  assert.match(suggestionWords({ key: "bar:60", do: "bar", sec: 60, times: 6 }, String).ask, /1-minute bars/);
});

test("turned down: not proposed again for a week, then again", () => {
  const h = decline(many(empty(), { kind: "block", block: "liq" }, 6), "add:liq", T0);
  assert.equal(suggest(h, board, listed, kinds, T0 + DAY), null);
  assert.equal(suggest(h, board, listed, kinds, T0 + 8 * DAY)?.key, "add:liq");
});

test("only fourteen days are kept and counted", () => {
  let h = many(empty(), { kind: "block", block: "liq" }, 9, T0 - 20 * DAY);
  assert.equal(suggest(h, board, listed, kinds, T0), null, "old uses do not count");
  h = note(h, { kind: "block", block: "signals" }, T0);
  assert.equal(Object.keys(h.days).length, 1, "old days are dropped when a new thing is noted");
  let g = empty();
  for (let d = 0; d < 30; d++) g = note(g, { kind: "market", symbol: "SOL" }, T0 + d * DAY);
  assert.equal(Object.keys(g.days).length, KEEP_DAYS);
});

test("what was stored is read safely", () => {
  assert.deepEqual(readHabits(null), empty());
  assert.deepEqual(readHabits("{nope"), empty());
  assert.deepEqual(readHabits('{"v":2,"days":{}}'), empty());
  const h = many(empty(), { kind: "block", block: "liq" }, 2);
  assert.deepEqual(readHabits(JSON.stringify(h)), h);
  const bad = readHabits(JSON.stringify({ v: 1, days: { "2026-11-14": { markets: { SOL: "x", BTC: -1, ETH: 2 }, blocks: null }, "oops": {} }, no: { a: 5 } }));
  assert.deepEqual(bad.days["2026-11-14"], { markets: { ETH: 2 }, blocks: {}, bars: {} });
  assert.equal(Object.keys(bad.days).length, 1);
});

test("orders sent: Positions is proposed after two, and an order counts three times toward its market", () => {
  const bare: BoardNow = { ...board, blocks: ["chart", "book", "order"] };
  let h = note(empty(), { kind: "order", symbol: "NVDA", leverage: 5, stop: true }, T0);
  assert.equal(suggest(h, bare, listed, kinds, T0), null);
  h = note(h, { kind: "order", symbol: "NVDA", leverage: 5, stop: true }, T0);
  const s = suggest(h, bare, listed, kinds, T0);
  assert.deepEqual(s, { key: "add:positions", do: "add", block: "positions", times: 2, from: "orders" });
  assert.match(suggestionWords(s!, () => "Positions").why, /placed 2 orders/);
  // two orders on NVDA are six toward the market: with Positions on the board, the market is proposed
  assert.equal(suggest(h, board, listed, kinds, T0)?.key, "group:NVDA");
});

test("orders at 10x or more: the Liquidation map; swaps: a Swap block unless a Token block is there", () => {
  let h = empty();
  for (let i = 0; i < 3; i++) h = note(h, { kind: "order", symbol: "SOL", leverage: 20 }, T0);
  const all = suggestAll(h, board, listed, kinds, T0);
  assert.deepEqual(all.map((s) => s.key), ["add:liq"]);
  assert.match(suggestionWords(all[0], () => "Liquidation map").why, /3 of your orders/);
  let g = empty();
  for (let i = 0; i < 3; i++) g = note(g, { kind: "swap" }, T0);
  const withSwap = [...kinds, "swap", "token"];
  assert.equal(suggest(g, board, listed, withSwap, T0)?.key, "add:swap");
  assert.equal(suggest(g, { ...board, blocks: [...board.blocks, "token"] }, listed, withSwap, T0), null);
});

test("every change the counts support is listed once, trading first", () => {
  let h = many(empty(), { kind: "block", block: "liq" }, 6);
  for (let i = 0; i < 3; i++) h = note(h, { kind: "order", symbol: "NVDA", leverage: 12 }, T0);
  h = many(h, { kind: "bar", sec: 60 }, 6);
  const keys = suggestAll(h, { ...board, blocks: ["chart"] }, listed, kinds, T0).map((s) => s.key);
  assert.deepEqual(keys, ["add:positions", "add:liq", "group:NVDA", "bar:60"]);
});

test("what an order was is not kept: only counts", () => {
  const h = note(empty(), { kind: "order", symbol: "SOL", leverage: 25, stop: false }, T0);
  const day = Object.values(h.days)[0];
  assert.deepEqual(day.acts, { open: 1, lev10: 1, nostop: 1 });
  assert.deepEqual(day.markets, { SOL: 3 });
  assert.deepEqual(readHabits(JSON.stringify(h)), h);
});

test("weekly chart habits use the weekly label", () => {
  const words = suggestionWords({ key: "bar:604800", do: "bar", sec: 604800, times: 5 }, String);
  assert.match(words.why, /weekly bars/); assert.equal(words.yes, "Use weekly");
});
