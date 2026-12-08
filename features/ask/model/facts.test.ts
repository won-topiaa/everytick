import { test } from "node:test";
import assert from "node:assert/strict";
import { barsFromCols, chartFacts, factsText, intervalName, isKorean, keyLevels, refuseQuestion, ASK_MAX, type Bar } from "./facts.ts";

const H = 3600;
const cols = {
  t: [1, 2, 3, 4, 5, 6].map((i) => 1_796_000_000 + i * H),
  o: [100, 101, 99, 104, 103, 95],
  h: [102, 103, 105, 106, 104, 97],
  l: [99, 98, 98, 102, 94, 93],
  c: [101, 99, 104, 103, 95, 96],
  v: [10, 10, 12, 60, 10, 11],
};

test("candles from the API's columns, bad rows dropped, oldest first", () => {
  const bars = barsFromCols({ ...cols, t: [...cols.t].reverse(), o: [...cols.o].reverse(), h: [...cols.h].reverse(), l: [...cols.l].reverse(), c: [...cols.c].reverse(), v: [...cols.v].reverse() });
  assert.equal(bars.length, 6);
  assert.ok(bars.every((b, i) => !i || b.t > bars[i - 1].t));
  assert.equal(barsFromCols({ t: [1], o: [0], h: [1], l: [1], c: [1], v: [1] }).length, 0);
  assert.deepEqual(barsFromCols(null), []);
  const stray = barsFromCols({ t: [1, 2], o: [2e-6, 2e-6], h: [3.4e-3, 2.1e-6], l: [1.9e-6, 1e-9], c: [2.05e-6, 1.95e-6], v: [1, 1] });
  assert.equal(stray[0].h, 2.05e-6, "a wick 1,700x past the body is cut to the body");
  assert.equal(stray[1].l, 1.95e-6);
  assert.equal(barsFromCols({ t: [1], o: [100], h: [150], l: [60], c: [110], v: [1] })[0].h, 150, "a long but real wick stays");
});

test("the chart period: change, extremes with their times, biggest candles, volume spikes", () => {
  const f = chartFacts(barsFromCols(cols), H)!;
  assert.equal(f.bars, 6);
  assert.equal(f.open, 100);
  assert.equal(f.close, 96);
  assert.equal(f.changePct.toFixed(2), "-4.00");
  assert.equal(f.high, 106); assert.equal(f.highAt, cols.t[3]);
  assert.equal(f.low, 93); assert.equal(f.lowAt, cols.t[5]);
  assert.equal(f.bigUp[0].t, cols.t[2], "99 to 104 rose most");
  assert.equal(f.bigDown[0].t, cols.t[4], "103 to 95 fell most");
  assert.deepEqual(f.spikes.map((s) => s.t), [cols.t[3]]);
  assert.equal(chartFacts(barsFromCols(cols), H, 2)!.bars, 2, "only the last bars");
  assert.equal(chartFacts([], H), null);
});

test("the data block names the asset, the numbers, the period and the headlines", () => {
  const f = chartFacts(barsFromCols(cols), H);
  const text = factsText(
    { symbol: "NVDAx", name: "NVIDIA", assetClass: "stock", ticker: "NVDA", issuer: "xStocks", sector: "AI & Semis" },
    { price: 145.7, change24h: -5.35, mcap: 77_275_676, holders: 235_217, dev_pct: 13.5 },
    f,
    [{ title: "Nvidia CEO to testify", source: "Yahoo Finance", time: 1_796_301_286_000 }],
    1_796_303_000_000,
  );
  assert.match(text, /NVIDIA \(NVDAx\), tokenized stock \(xStocks\) tracking NVDA, sector AI & Semis/);
  assert.match(text, /24h -5\.35%/);
  assert.match(text, /6 1h candles/);
  assert.match(text, /Nvidia CEO to testify \(Yahoo Finance\)/);
  assert.doesNotMatch(text, /creator holds/, "creator share only for memes");
  assert.match(factsText({ symbol: "X", name: "X", assetClass: "meme" }, null, null, []), /no candles available[\s\S]*none found/);
});

test("interval names and question limits", () => {
  assert.deepEqual([60, 900, 3600, 14_400, 86_400, 604_800, 15].map(intervalName), ["1m", "15m", "1h", "4h", "1D", "1W", "15s"]);
  assert.equal(refuseQuestion("  "), "Type a question first.");
  assert.match(refuseQuestion("x".repeat(ASK_MAX + 1))!, /under 500/);
  assert.equal(refuseQuestion("What happened here?"), null);
});

test("support and resistance: zones the price turned at twice or more, nearest first, split at the last close", () => {
  // lows near 100 three times, highs near 110 twice, one lone high at 120
  const path = [105, 101, 100, 103, 108, 110, 107, 104, 100.3, 102, 106, 109.8, 106, 104, 103, 120, 104, 100.2, 103, 105];
  const bars: Bar[] = path.map((p, i) => ({ t: 1000 + i * 60, o: p, h: p + 0.1, l: p - 0.1, c: p, v: 1 }));
  const { support, resistance } = keyLevels(bars, 105, 0.006);
  assert.equal(support.length, 1);
  assert.ok(Math.abs(support[0].price - 100.1) < 0.3 && support[0].touches === 3, JSON.stringify(support));
  assert.equal(resistance.length, 1, "the lone 120 is not a zone");
  assert.ok(Math.abs(resistance[0].price - 110) < 0.3 && resistance[0].touches === 2, JSON.stringify(resistance));
  assert.equal(resistance[0].lastAt, bars[11].t);
});

test("a Korean question gets KST times in the data; the averages and zones are written out", () => {
  assert.ok(isKorean("이 차트 기간에 무슨 일이 있었어?"));
  assert.ok(!isKorean("What happened?"));
  const path = Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 3) * 5);
  const bars: Bar[] = path.map((p, i) => ({ t: 1_796_000_400 + i * 3600, o: p, h: p + 0.5, l: p - 0.5, c: p, v: 1 }));
  const f = chartFacts(bars, 3600, 150)!;
  assert.ok(f.avg20 != null && f.avg50 != null);
  const ko = factsText({ symbol: "X", name: "X", assetClass: "meme" }, null, f, [], 1_796_303_000_000, "KST");
  assert.match(ko, /KST/);
  assert.doesNotMatch(ko, /UTC/);
  assert.match(ko, /Price zones the chart turned at more than once: support/);
  assert.match(ko, /20-candle average .*50-candle average .*last price is (above|below) the 20-candle average and (above|below) the 50-candle average\./);
  assert.match(factsText({ symbol: "X", name: "X", assetClass: "meme" }, null, f, []), /UTC/);
});
