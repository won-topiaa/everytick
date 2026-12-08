import assert from "node:assert/strict";
import test from "node:test";
import { tapeBars } from "./tapebars.ts";
import { foldLive, type Bar } from "../../charts/server/bars.ts";
import type { TapePrint } from "./tapeparse.ts";

const print = (id: string, time: number, price: number, quote: number): TapePrint => ({
  id, time, price, quote, base: quote / price, side: "buy",
  sol: null, wallet: "trader", slot: 1, rx: time,
});
const bar = (time: number, close: number): Bar => ({
  time, open: close, high: close, low: close, close, volume: 1000, baseVolume: 0.02, count: 10,
});

test("delayed reference history replaces only partial coverage, never the canonical live bucket", () => {
  const start = 1796608800;
  const prints = [
    print("partial", (start + 800) * 1000, 46940, 200),
    print("whole", (start + 905) * 1000, 46960, 500),
  ];
  const coverFrom = prints[0].time;
  const first = tapeBars(prints, 900, [], coverFrom);
  assert.deepEqual(first.map((b) => b.time), [start, start + 900]);
  const reference = [bar(start - 900, 46800), bar(start, 46900), bar(start + 900, 46950)];
  const refreshed = tapeBars(prints, 900, reference, coverFrom);
  assert.deepEqual(refreshed.map((b) => b.close), [46800, 46900, 46960]);
  assert.equal(refreshed.at(-1)!.volume, 500);
  assert.deepEqual(tapeBars(prints, 900, reference, coverFrom), refreshed);
});

test("snapshot and live folding agree on dust outliers, volume and genuine large price moves", () => {
  const t = 1796609700;
  const prints = [
    print("a", t * 1000, 46900, 5000),
    print("dust", (t + 1) * 1000, 94000, 12),
    print("b", (t + 2) * 1000, 46910, 6000),
    print("move", (t + 3) * 1000, 52000, 10000),
  ];
  const [snapshot] = tapeBars(prints, 900);
  let live: ReturnType<typeof foldLive> | undefined;
  for (const p of prints) live = foldLive(live?.bar, live?.seen ?? null, { ...p, time: p.time / 1000 }, 900);
  assert.deepEqual(live!.bar, snapshot);
  assert.deepEqual([snapshot.open, snapshot.high, snapshot.low, snapshot.close], [46900, 52000, 46900, 52000]);
  assert.equal(snapshot.volume, 21012);
  assert.equal(snapshot.count, 4);
  const displayed = tapeBars(prints.map((p) => ({ ...p, price: p.price / 10, base: p.base * 10 })), 900)[0];
  assert.equal(displayed.close, snapshot.close / 10);
  assert.equal(displayed.volume, snapshot.volume);
  assert.ok(Math.abs(displayed.baseVolume - snapshot.baseVolume * 10) < 1e-12);
});

test("an unavailable reference does not manufacture OHLC when canonical prints are absent", () => {
  assert.deepEqual(tapeBars([], 900), []);
  const history = [bar(1796608800, 46900), bar(1796609700, 46920)];
  assert.deepEqual(tapeBars([], 900, history, 1796609800000), history);
  const thin = tapeBars([
    print("first", 1796609700000, 1, 3),
    print("second", 1796609701000, 1.2, 4),
  ], 1);
  assert.deepEqual(thin.map((b) => [b.time, b.close]), [[1796609700, 1], [1796609701, 1.2]]);
});
