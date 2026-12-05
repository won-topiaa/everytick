import { test } from "node:test";
import assert from "node:assert/strict";
import { RANGE_MAX_BARS, checkRange, frameSummaries, periodBars, periodStudies, studyLines } from "./studies.ts";
import type { Bar } from "./facts.ts";

const T0 = 1_760_000_000 - (1_760_000_000 % 3600);
const bars = (n: number, step = 60, f = (i: number) => 100 + i): Bar[] =>
  Array.from({ length: n }, (_, i) => ({ t: T0 + i * step, o: f(i), h: f(i) + 1, l: f(i) - 1, c: f(i), v: 10 }));

test("a period from the browser is checked before it is used", () => {
  const now = T0 + 10_000;
  assert.deepEqual(checkRange({ from: T0, to: T0 + 600, kind: "selection" }, 60, now), { from: T0, to: T0 + 600, kind: "selection" });
  assert.equal(checkRange({ from: T0, to: T0 + 600, kind: "other" }, 60, now)?.kind, "view");
  assert.equal(checkRange({ from: T0 + 0.5, to: T0 + 600 }, 60, now), null);
  assert.equal(checkRange({ from: T0 + 600, to: T0 }, 60, now), null);
  assert.equal(checkRange({ from: T0, to: now + 3600 }, 60, now), null);
  assert.equal(checkRange({ from: 1000, to: 2000 }, 60, now), null);
  assert.equal(checkRange({ from: now - 60 * RANGE_MAX_BARS, to: now }, 60, now), null);
  assert.equal(checkRange("x", 60, now), null);
});

test("the period's candles, with the earlier ones kept only for the studies to settle", () => {
  const all = bars(600);
  const p = periodBars(all, { from: all[400].t, to: all[449].t, kind: "view" });
  assert.equal(p.bars.length, 50);
  assert.equal(p.bars[0], all[400]);
  assert.equal(p.upto[p.upto.length - 1], all[449]);
  assert.equal(p.upto.length, 250);
  assert.equal(p.note, null);
  const none = periodBars(all, { from: T0 - 9000, to: T0 - 8000, kind: "view" });
  assert.equal(none.bars.length, 150);
  assert.match(none.note!, /fewer than two/);
  assert.match(periodBars(all, { from: T0 - 600, to: all[10].t, kind: "view" }).note!, /before the earliest/);
});

test("studies the candles cannot support are written as not enough, never guessed", () => {
  const few = bars(5);
  const s = periodStudies(few, few, 60)!;
  assert.equal(s.rsi, null);
  assert.equal(s.volRatio, null);
  assert.equal(s.streak, 4);
  const text = studyLines(s, [], 60, null, null).join("\n");
  assert.match(text, /not enough candles/i);
  assert.doesNotMatch(text, /\b(buy|sell|signal)\b/i);
});

test("a steady rise reads as a full RSI, at the period's high, and longer timeframes are folded from the same candles", () => {
  const all = bars(1200);
  const s = periodStudies(all.slice(-150), all, 60)!;
  assert.equal(s.rsi, 100);
  assert.equal(s.fromHighPct < 0 && s.fromHighPct > -1, true);
  const f = frameSummaries(all, 60, all[all.length - 1].t + 60);
  assert.deepEqual(f.map((x) => x.frame), [900, 3600]);
  assert.equal(f[0].vsAvg20, "above");
});
