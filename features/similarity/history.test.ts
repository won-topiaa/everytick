import { test } from "node:test";
import assert from "node:assert/strict";
import { deepen, type OlderPage } from "./history.ts";
import type { Candle } from "./model.ts";

const step = 3600;
const bar = (i: number): Candle => ({ time: i * step, open: 1, high: 1, low: 1, close: 1, volume: 1, count: 1 });
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => bar(from + k));
/** a market whose history is bars 0..end-1, served `size` at a time before a cursor, as the chart's scroll-back */
function market(end: number, size: number) {
  const asked: number[] = [];
  const read = async (before: number): Promise<OlderPage | null> => {
    asked.push(before);
    const last = Math.ceil(before / step), first = Math.max(0, last - size);
    return { bars: range(first, last), more: first > 0 };
  };
  return { read, asked };
}

test("older pages are read from the oldest held, oldest first, until there are enough bars", async () => {
  const m = market(10_000, 1200), head = range(8000, 10_000);
  const all = await deepen(head, m.read, 6000);
  assert.deepEqual(m.asked, [8000, 6800, 5600, 4400].map((i) => i * step));
  assert.equal(all.length, 2000 + 4 * 1200);
  assert.ok(all.every((b, i) => !i || b.time === all[i - 1].time + step), "no bar twice, none missing");
  assert.equal(all.at(-1)!.time, head.at(-1)!.time);
});

test("the history's end, a page still being fetched, an unreadable page or the time used stop the reading", async () => {
  const short = market(2500, 1200);
  assert.equal((await deepen(range(2000, 2500), short.read)).length, 2500);
  assert.equal(short.asked.length, 2);

  let n = 0;
  const pending = async (before: number): Promise<OlderPage | null> =>
    ++n === 1 ? { bars: range(before / step - 100, before / step), more: true } : { bars: [], more: true, pending: true };
  assert.equal((await deepen(range(1000, 1100), pending)).length, 200);

  const failing = async (): Promise<OlderPage | null> => { throw Error("503"); };
  assert.equal((await deepen(range(1000, 1100), failing)).length, 100);

  let clock = 0;
  const slow = market(10_000, 100);
  const timed = async (before: number) => { clock += 2000; return slow.read(before); };
  await deepen(range(9900, 10_000), timed, 6000, 5000, () => clock);
  assert.equal(slow.asked.length, 3);
});

test("bars at or after the cursor in a page are left to the newer page; a page that does not go back ends it", async () => {
  const overlapping = async (before: number): Promise<OlderPage | null> => ({ bars: range(before / step - 5, before / step + 3), more: true });
  const all = await deepen(range(100, 110), overlapping, 20);
  assert.deepEqual(all.map((b) => b.time / step), range(90, 110).map((b) => b.time / step));
  const stuck = async (): Promise<OlderPage | null> => ({ bars: [bar(500)], more: true });
  assert.equal((await deepen(range(100, 110), stuck)).length, 10);
});
