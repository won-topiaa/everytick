import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeMarks, slimOf } from "./marks.ts";

const row = (symbol: string, mark: number, o: Record<string, unknown> = {}) => ({ symbol, name: symbol + " name", maxLeverage: 10, mark, oracle: mark, mid: mark, prev: mark, change: 0.0123456, volume: 1234.56, openInterest: 17.6913, funding: 0.00125648421, ...o });

test("only the numbers are sent, at the precision the screen shows", () => {
  assert.deepEqual(slimOf([row("BTC", 64430)]), [["BTC", 64430, 64430, 64430, 64430, 0.01235, 1235, 17.6913, 0.001256]]);
  assert.deepEqual(slimOf([row("X", 1, { oracle: null, openInterest: 0.3, funding: NaN })])[0], ["X", 1, null, 1, 1, 0.01235, 1235, 0.3, null]);
});

test("a merge that changes nothing is the same list; a market that did not move is the same row", () => {
  const rows = [row("BTC", 64430), row("SOL", 72.9), row("ETH", 1650)];
  const same = mergeMarks(rows, slimOf(rows));
  assert.equal(same.rows, rows); assert.equal(same.stale, false);
  // jitter under what the screen shows is not a change
  assert.equal(mergeMarks(rows, slimOf(rows.map((r) => ({ ...r, change: r.change + 1e-7, volume: r.volume + 0.2 })))).rows, rows);
  const moved = mergeMarks(rows, slimOf([row("BTC", 64430), row("SOL", 73.1), row("ETH", 1650)]));
  assert.notEqual(moved.rows, rows);
  assert.equal(moved.rows[0], rows[0]); assert.equal(moved.rows[2], rows[2]);
  assert.equal(moved.rows[1].mark, 73.1); assert.equal(moved.rows[1].name, "SOL name"); assert.equal(moved.rows[1].maxLeverage, 10);
  assert.equal(rows[1].mark, 72.9);                                  // the list given is not changed
});

test("a market listed or delisted since says the whole list is stale", () => {
  const rows = [row("BTC", 64430), row("SOL", 72.9)];
  assert.equal(mergeMarks(rows, slimOf([...rows, row("NEW", 1)])).stale, true);
  assert.equal(mergeMarks(rows, slimOf([rows[0]])).stale, true);
  assert.equal(mergeMarks(rows, slimOf([rows[0]])).rows, rows);
  assert.equal(mergeMarks([], []).stale, false);
});
