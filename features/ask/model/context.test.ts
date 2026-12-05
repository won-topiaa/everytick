import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDrawings, drawingLines, lastClosure, myTrades, premiumStats, shareLines, similarityLines, tradeLines } from "./context.ts";
import type { Bar } from "./facts.ts";

const when = (t: number) => new Date(t * 1000).toISOString().slice(0, 16) + "Z";
const bar = (t: number, c: number, o = c): Bar => ({ t, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 1 });
const at = (iso: string) => Date.parse(iso) / 1000;

test("the token's gap to the share is read only where both have the candle", () => {
  const t = at("2026-03-02T15:00:00Z");
  const token = [bar(t, 101), bar(t + 60, 103), bar(t + 120, 99), bar(t + 180, 500)];
  const share = [bar(t, 100), bar(t + 60, 100), bar(t + 120, 100)];
  const p = premiumStats(token, share, t, t + 600)!;
  assert.equal(p.n, 3);
  assert.equal(p.maxAt, t + 60);
  assert.equal(p.minAt, t + 120);
  assert.equal(p.currentAt, t + 120);
  assert.ok(Math.abs(p.mean - 1) < 1e-9);
  assert.equal(premiumStats(token, [], t, t + 600), null);
  assert.match(shareLines(null, 60, null, when).join(" "), /not available.*not available/);
});

test("the token over the weekend against Monday's opening gap", () => {
  // Friday 2026-03-06 regular close 21:00Z (16:00 New York), Monday 2026-03-09 open 13:30Z (daylight saving)
  const fri = at("2026-03-06T20:55:00Z"), mon = at("2026-03-09T13:30:00Z");
  const share = [bar(fri - 300, 99), bar(fri, 100), bar(mon, 102, 105), bar(mon + 300, 103)];
  const token = [bar(fri, 100), bar(mon - 300, 110), bar(mon, 104)];
  const c = lastClosure(token, share, mon + 900)!;
  assert.equal(c.closeAt, fri + 300);
  assert.equal(c.openAt, mon);
  assert.equal(c.tokenBeforeOpen, 110);
  const line = shareLines(null, 60, c, when)[1];
  assert.match(line, /token moved \+10\.00%/);
  assert.match(line, /opened \+5\.00%/);
  // Saturday: still shut, the move so far
  const sat = lastClosure([bar(fri, 100), bar(fri + 3600 * 20, 95)], share.slice(0, 2), at("2026-03-07T18:00:00Z"))!;
  assert.equal(sat.openAt, null);
  assert.match(shareLines(null, 60, sat, when)[1], /-5\.00% since then/);
});

test("only the signed-in wallet's own trades are summarised", () => {
  const prints = [
    { time: 1_760_000_000, price: 10, base: 1, side: "buy" as const, wallet: "me" },
    { time: 1_760_000_060, price: 20, base: 3, side: "buy" as const, wallet: "me" },
    { time: 1_760_000_120, price: 30, base: 2, side: "sell" as const, wallet: "me" },
    { time: 1_759_999_000, price: 1, base: 100, side: "buy" as const, wallet: "other" },
  ];
  const t = myTrades(prints, "me")!;
  assert.equal(t.buys, 2);
  assert.equal(t.avgBuy, 17.5);
  assert.equal(t.avgSell, 30);
  assert.equal(t.since, 1_759_999_000);
  assert.equal(myTrades(prints, "nobody"), null);
  const text = tradeLines(t, 2, 35, t.since, when).join(" ");
  assert.match(text, /\+100\.00% from it/);
  assert.match(text, /holds 2 of this token/);
  assert.match(tradeLines(null, null, 1, null, when).join(" "), /none found.*not available/);
});

test("drawings from the browser are checked: kinds, points, times, prices, count", () => {
  const now = 1_770_000_000, p = (time: number, price: number) => ({ time, price });
  const ok = checkDrawings([
    { type: "horizontal", points: [p(now, 10)], text: "secret" },
    { type: "fib", points: [p(now - 100, 10), p(now, 20)] },
    { type: "trend", points: [p(now, 10)] },
    { type: "text", points: [p(now, 10)] },
    { type: "box", points: [p(now, -1), p(now, 2)] },
    { type: "ray", points: [p(now + 400 * 86_400, 1), p(now, 2)] },
    { type: "horizontal", points: [p(now + 0.5, 1)] },
  ], now);
  assert.deepEqual(ok.map((d) => d.type), ["horizontal", "fib"]);
  assert.equal("text" in ok[0], false);
  assert.equal(checkDrawings(Array(20).fill({ type: "horizontal", points: [p(now, 1)] }), now).length, 8);
  assert.deepEqual(checkDrawings("x", now), []);
});

test("drawings are read at the latest candle and labelled as the user's own", () => {
  const t = 1_770_000_000, p = (time: number, price: number) => ({ time, price });
  const text = drawingLines([
    { type: "fib", points: [p(t - 100, 100), p(t, 200)] },
    { type: "channel", points: [p(t - 100, 100), p(t, 110), p(t - 100, 120)] },
    { type: "extended", points: [p(t - 200, 100), p(t - 100, 110)] },
  ], 125, t, when)[0];
  assert.match(text, /user's own marks/);
  assert.match(text, /between the 0\.236 and 0\.382 levels/);
  assert.match(text, /channel, at the latest candle 110 – 130: the price is inside it/);
  assert.match(text, /extended line at 120/);
  assert.deepEqual(drawingLines([], 1, t, when), []);
});

test("similar patterns are past statistics with their sample size, never a forecast", () => {
  const r = { matches: [{ start_time: 1_760_000_000, end_time: 1_760_003_600, score: 0.91 }], summary_stats: { "5": { sample_count: 4, up_count: 3, avg_return_pct: 1.2, median_return_pct: 0.8 } } };
  const text = similarityLines(r, [5, 10], 60, 60, "AAPL", when)[0];
  assert.match(text, /3 of 4 rose/);
  assert.match(text, /not a forecast/);
  assert.doesNotMatch(text, /after 10 candles/);
  assert.deepEqual(similarityLines(null, [5], 60, 60, "AAPL", when), []);
  assert.deepEqual(similarityLines({ matches: [], summary_stats: {} }, [5], 60, 60, "AAPL", when), []);
});
