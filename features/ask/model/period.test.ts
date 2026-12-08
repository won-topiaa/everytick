import { test } from "node:test";
import assert from "node:assert/strict";
import { RANGE_MAX_BARS, dragPeriod, formatLocal, parseLocal, periodError, periodInterval, periodLabel, periodZone } from "./period.ts";
import { PeriodUnavailable, checkCustom, checkRange, periodBars } from "./studies.ts";
import { cacheKey } from "../server/cache.ts";
import type { Bar } from "./facts.ts";

const NOW = 1_796_000_000;
const DAY = 86_400;

test("a period the user sets is refused when empty, reversed, in the future, too early, too short or too long", () => {
  assert.equal(periodError(null, NOW), "empty");
  assert.equal(periodError({ from: null, to: NOW }, NOW), "empty");
  assert.equal(periodError({ from: 1.5 + NOW, to: NOW }, NOW), "empty");
  assert.equal(periodError({ from: NOW - 60, to: NOW - 3600 }, NOW), "order");
  assert.equal(periodError({ from: NOW - 60, to: NOW - 60 }, NOW), "order");
  assert.equal(periodError({ from: NOW - DAY, to: NOW + 3600 }, NOW), "future");
  assert.equal(periodError({ from: 1_000_000_000, to: NOW }, NOW), "early");
  assert.equal(periodError({ from: NOW - 60, to: NOW }, NOW), "short");
  assert.equal(periodError({ from: NOW - 2001 * DAY, to: NOW }, NOW), "long");
  assert.equal(periodError({ from: NOW - DAY, to: NOW }, NOW), null);
});

test("the candle interval fits the period: the chart's, a longer one for a long period, a shorter one for a short one", () => {
  // a day on a 1-minute chart: 1,441 candles fit
  assert.equal(periodInterval({ from: NOW - DAY, to: NOW }, 60), 60);
  // a month on a 1-minute chart: 43,201 candles do not; 15 minutes (2,881) neither; 1 hour (721) does
  assert.equal(periodInterval({ from: NOW - 30 * DAY, to: NOW }, 60), 3600);
  // a year: daily candles
  assert.equal(periodInterval({ from: NOW - 365 * DAY, to: NOW }, 3600), 86_400);
  // three hours on a daily chart: too few daily candles, so the longest interval giving 20 (5 minutes: 37)
  assert.equal(periodInterval({ from: NOW - 3 * 3600, to: NOW }, 86_400), 300);
  // ten minutes: the shortest there is
  assert.equal(periodInterval({ from: NOW - 600, to: NOW }, 3600), 60);
  // never more than RANGE_MAX_BARS candles
  for (const days of [1, 7, 30, 90, 365, 1500]) {
    const iv = periodInterval({ from: NOW - days * DAY, to: NOW }, 60)!;
    assert.ok((days * DAY) / iv + 1 <= RANGE_MAX_BARS, days + "d on " + iv);
  }
  assert.equal(periodInterval({ from: NOW - 2100 * DAY, to: NOW }, 60), null);
});

test("the server checks a set period itself and names the interval it reads it on", () => {
  assert.deepEqual(checkCustom({ from: NOW - 30 * DAY, to: NOW, kind: "custom" }, 60, NOW), { ok: true, range: { from: NOW - 30 * DAY, to: NOW, kind: "custom" }, interval: 3600 });
  assert.deepEqual(checkCustom({ from: NOW, to: NOW - DAY, kind: "custom" }, 60, NOW), { ok: false, error: "order" });
  assert.deepEqual(checkCustom({ from: "1", to: NOW, kind: "custom" }, 60, NOW), { ok: false, error: "empty" });
  assert.deepEqual(checkCustom(null, 60, NOW), { ok: false, error: "empty" });
  // a set period is never read as a screen range (whose failures fall back to the latest candles)
  assert.equal(checkRange({ from: NOW - DAY, to: NOW, kind: "custom" }, 60, NOW), null);
});

test("a set period with no candles is an error, not the latest candles in its place", () => {
  const T = NOW - 10 * DAY;
  const all: Bar[] = Array.from({ length: 300 }, (_, i) => ({ t: T + i * 3600, o: 1, h: 2, l: 0.5, c: 1, v: 1 }));
  // before the first candle
  assert.throws(() => periodBars(all, { from: T - 5 * DAY, to: T - 4 * DAY, kind: "custom" }), (e: unknown) => e instanceof PeriodUnavailable && e.earliest === T);
  // the same period sent as a screen range keeps the old behaviour (latest candles, with a note)
  assert.ok(periodBars(all, { from: T - 5 * DAY, to: T - 4 * DAY, kind: "view" }).note);
  // a period starting before the data is read from the first candle and says so
  const p = periodBars(all, { from: T - DAY, to: T + 5 * 3600, kind: "custom" });
  assert.equal(p.bars[0].t, T);
  assert.match(p.note!, /earliest/);
  // two different periods read different candles
  const a = periodBars(all, { from: T + 10 * 3600, to: T + 40 * 3600, kind: "custom" }), b = periodBars(all, { from: T + 100 * 3600, to: T + 160 * 3600, kind: "custom" });
  assert.deepEqual([a.bars[0].t, a.bars.length, b.bars[0].t, b.bars.length], [T + 10 * 3600, 31, T + 100 * 3600, 61]);
});

test("times typed in the Ask box are read in KST for Korean and UTC otherwise", () => {
  const kst = periodZone(true), utc = periodZone(false);
  assert.equal(parseLocal("2026-12-01T09:00", kst.offset), Date.UTC(2026, 11, 1, 0, 0) / 1000);
  assert.equal(parseLocal("2026-12-01T09:00", utc.offset), Date.UTC(2026, 11, 1, 9, 0) / 1000);
  for (const bad of ["", "2026-13-01T00:00", "2026-02-30T00:00", "2026-12-01 09:00", "2026-12-01T24:00"]) assert.equal(parseLocal(bad, 0), null, bad);
  const t = Date.UTC(2026, 11, 3, 9, 30) / 1000;
  assert.equal(parseLocal(formatLocal(t, kst.offset), kst.offset), t);
  assert.equal(periodLabel({ from: Date.UTC(2026, 11, 1, 0) / 1000, to: Date.UTC(2026, 11, 3, 9) / 1000 }, kst), "2026-12-01 09:00 – 12-03 18:00 KST");
});

test("answers to different set periods are cached apart", () => {
  const base = { ko: true, question: "무슨 일?", mint: "M", interval: 3600, lastCandle: 1, headlines: "h", owner: null };
  const key = (range: string) => cacheKey({ ...base, range });
  assert.notEqual(key("custom:1-2"), key("custom:1-3"));
  assert.notEqual(key("custom:1-2"), key("view:1-2"));
  assert.notEqual(key("custom:1-2"), key("latest"));
});

test("a span dragged on the chart is the candle times under its ends, either way round, held to the chart's candles", () => {
  const bounds = { first: NOW - 10 * DAY, last: NOW - 3600 };
  assert.deepEqual(dragPeriod(NOW - 2 * DAY, NOW - DAY, bounds), { from: NOW - 2 * DAY, to: NOW - DAY });
  assert.deepEqual(dragPeriod(NOW - DAY, NOW - 2 * DAY, bounds), { from: NOW - 2 * DAY, to: NOW - DAY });
  // past the newest candle (the empty slots ahead) the span ends on it, never in the future
  assert.deepEqual(dragPeriod(NOW - DAY, NOW + DAY, bounds), { from: NOW - DAY, to: NOW - 3600 });
  assert.deepEqual(dragPeriod(NOW - 99 * DAY, NOW - 9 * DAY, bounds), { from: NOW - 10 * DAY, to: NOW - 9 * DAY });
  assert.equal(dragPeriod(null, NOW, bounds), null);
  assert.equal(dragPeriod(NOW - DAY, NOW, null), null);
  // a press without a drag is one candle: refused as too short, in the same words as typed dates
  const tap = dragPeriod(NOW - DAY, NOW - DAY, bounds)!;
  assert.equal(periodError(tap, NOW), "order");
  assert.equal(periodError(dragPeriod(NOW - DAY, NOW - DAY + 60, bounds), NOW), "short");
  assert.equal(periodError(dragPeriod(NOW - 2 * DAY, NOW - DAY, bounds), NOW), null);
});
