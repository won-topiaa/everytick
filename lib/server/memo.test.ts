import { test } from "node:test";
import assert from "node:assert/strict";
import { cachedJson } from "./memo.ts";

test("cache cleanup preserves same-key coalescing while more than 2000 keys are live", async () => {
  for (let i = 0; i < 2001; i++) await cachedJson("fixture:" + i, 1000, () => i);
  let builds = 0, finish!: () => void;
  const wait = new Promise<void>(ok => { finish = ok; });
  const get = () => cachedJson("fixture:pending", 1000, async () => { builds++; await wait; return 42; });
  const first = get();
  await cachedJson("fixture:new", 1000, () => true);
  const second = get();
  finish();
  const bodies = await Promise.all([first,second].map(async response => (await response).json()));
  assert.deepEqual(bodies, [42,42]); assert.equal(builds, 1);
});

test("a synchronous read error allows the next request to rebuild", async () => {
  await assert.rejects(cachedJson("fixture:throws", 1000, () => { throw Error("not ready"); }));
  assert.deepEqual(await (await cachedJson("fixture:throws", 1000, () => "ready")).json(), "ready");
});

test("large chart responses share one serialization and keep independent response bodies", async () => {
  const value = { title: "주식 차트", rows: Array.from({ length: 2000 }, (_, i) => i + 0.125) };
  let builds = 0;
  const get = () => cachedJson("fixture:candles", 5000, () => { builds++; return value; });
  const first = await get();
  const bytes = (await first.body!.getReader().read()).value!;
  bytes.fill(0);
  const second = await get();
  assert.deepEqual(await second.json(), value);
  assert.equal(second.headers.get("content-type"), "application/json");
  assert.equal(builds, 1);
});
