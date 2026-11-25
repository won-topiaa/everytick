import assert from "node:assert/strict";
import test from "node:test";
import { applyBoost, crossWalletWash, epochStart, isFinal, referrerShare, scoreFills, scoreQuotes, tieredUsd, type Fill, type Weights } from "./score.ts";

const weights: Weights = {
  makerPointsPerUsd: 1,
  takerPointsPerUsd: 0.35,
  holdPointsPerUsdHour: 0.01,
  minHoldUsd: 25,
  dailyVolumeCapUsd: 100,
  holdDailyCapPoints: 10,
  roundTripWindowSec: 90,
  referrerShareBps: 1000,
  refereeBoostBps: 1500,
  refereeBoostEpochs: 4,
};

function fill(partial: Partial<Fill> & Pick<Fill, "id" | "time" | "baseDelta">): Fill {
  return {
    market: "SOL",
    price: 100,
    baseAfter: 0,
    liquidity: "taker",
    tradeType: "market",
    signature: partial.id,
    ...partial,
  };
}

test("maker volume is worth more than taker volume", () => {
  const rows = scoreFills([
    fill({ id: "m", time: 1_700_000_000, baseDelta: 1, liquidity: "maker", baseAfter: 1 }),
    fill({ id: "t", time: 1_700_000_500, baseDelta: 1, liquidity: "taker", baseAfter: 2 }),
  ], { ...weights, dailyVolumeCapUsd: 1_000_000 }, 1_700_000_500);
  const maker = rows.find((row) => row.id === "trade:m");
  const taker = rows.find((row) => row.id === "trade:t");
  assert.equal(maker?.points, 100);
  assert.equal(taker?.points, 35);
});

test("a self-trade in one signature does not count", () => {
  const rows = scoreFills([
    fill({ id: "a", time: 1_700_000_000, baseDelta: 1, signature: "same" }),
    fill({ id: "b", time: 1_700_000_000, baseDelta: -1, signature: "same" }),
  ], weights, 1_700_000_000);
  assert.equal(rows.filter((row) => row.kind === "trade").length, 0);
});

test("an opposite round trip inside the window does not count", () => {
  const rows = scoreFills([
    fill({ id: "open", time: 1_700_000_000, baseDelta: 1, baseAfter: 1 }),
    fill({ id: "flat", time: 1_700_000_030, baseDelta: -1, baseAfter: 0 }),
  ], weights, 1_700_000_030);
  assert.equal(rows.filter((row) => row.kind === "trade").length, 0);
});

test("a later opposite trade outside the window still counts", () => {
  const rows = scoreFills([
    fill({ id: "open", time: 1_700_000_000, baseDelta: 1, baseAfter: 1, liquidity: "maker" }),
    fill({ id: "flat", time: 1_700_000_200, baseDelta: -1, baseAfter: 0, liquidity: "taker" }),
  ], weights, 1_700_000_200);
  assert.equal(rows.filter((row) => row.kind === "trade").length, 2);
});

test("liquidations and ADL do not count", () => {
  const rows = scoreFills([
    fill({ id: "liq", time: 1_700_000_000, baseDelta: -1, tradeType: "liquidation" }),
    fill({ id: "adl", time: 1_700_000_010, baseDelta: -1, tradeType: "adl" }),
  ], weights, 1_700_000_010);
  assert.equal(rows.filter((row) => row.kind === "trade").length, 0);
});

test("a busy day is capped", () => {
  const rows = scoreFills([
    fill({ id: "a", time: 1_700_000_000, baseDelta: 1, liquidity: "maker" }),
    fill({ id: "b", time: 1_700_000_400, baseDelta: 1, liquidity: "maker" }),
  ], weights, 1_700_000_400);
  const points = rows.filter((row) => row.kind === "trade").reduce((sum, row) => sum + row.points, 0);
  assert.equal(points, 100);
});

test("holding a position earns a small bonus", () => {
  const rows = scoreFills([
    fill({ id: "open", time: 1_700_000_000, baseDelta: 1, baseAfter: 1, liquidity: "maker" }),
  ], weights, 1_700_000_000 + 2 * 3600);
  const held = rows.filter((row) => row.kind === "hold").reduce((sum, row) => sum + row.points, 0);
  assert.ok(Math.abs(held - 2) < 1e-9);
});

test("a dust position does not earn a holding bonus", () => {
  const rows = scoreFills([
    fill({ id: "open", time: 1_700_000_000, baseDelta: 0.1, price: 100, baseAfter: 0.1 }),
  ], { ...weights, minHoldUsd: 25 }, 1_700_000_000 + 3600);
  assert.equal(rows.some((row) => row.kind === "hold"), false);
});

test("a new trader's boost and the referrer share use the config", () => {
  assert.ok(Math.abs(applyBoost(100, 0, 6 * 24 * 3600, weights) - 115) < 1e-9);
  assert.equal(applyBoost(100, 0, 28 * 24 * 3600, weights), 100);
  assert.equal(referrerShare(115, weights), 11.5);
});

test("maker against maker round trips count; a taker leg still nets", () => {
  const w = { ...weights, dailyVolumeCapUsd: 1_000_000 };
  const mm = scoreFills([
    fill({ id: "bid", time: 1_700_000_000, baseDelta: 1, baseAfter: 1, liquidity: "maker" }),
    fill({ id: "ask", time: 1_700_000_020, baseDelta: -1, baseAfter: 0, liquidity: "maker" }),
  ], w, 1_700_000_020).filter((r) => r.kind === "trade");
  assert.equal(mm.length, 2);
  const mt = scoreFills([
    fill({ id: "bid", time: 1_700_000_000, baseDelta: 1, baseAfter: 1, liquidity: "maker" }),
    fill({ id: "out", time: 1_700_000_020, baseDelta: -1, baseAfter: 0, liquidity: "taker" }),
  ], w, 1_700_000_020).filter((r) => r.kind === "trade");
  assert.equal(mt.length, 0);
  const off = scoreFills([
    fill({ id: "bid", time: 1_700_000_000, baseDelta: 1, baseAfter: 1, liquidity: "maker" }),
    fill({ id: "ask", time: 1_700_000_020, baseDelta: -1, baseAfter: 0, liquidity: "maker" }),
  ], { ...w, makerRoundTrips: false }, 1_700_000_020).filter((r) => r.kind === "trade");
  assert.equal(off.length, 0);
});

test("volume earns along tiers in time order", () => {
  const tiers = [{ upToUsd: 100, mult: 1 }, { upToUsd: 300, mult: 0.5 }, { upToUsd: null, mult: 0.1 }];
  assert.equal(tieredUsd(0, 100, tiers), 100);
  assert.equal(tieredUsd(50, 100, tiers), 75);
  assert.equal(tieredUsd(0, 500, tiers), 100 + 100 + 20);
  assert.equal(tieredUsd(400, 100, tiers), 10);
  const rows = scoreFills([
    fill({ id: "a", time: 1_700_000_000, baseDelta: 2, baseAfter: 2, liquidity: "maker" }),
    fill({ id: "b", time: 1_700_000_500, baseDelta: 2, baseAfter: 4, liquidity: "maker" }),
  ], { ...weights, volumeTiers: tiers }, 1_700_000_500);
  const a = rows.find((r) => r.id === "trade:a")!;
  const b = rows.find((r) => r.id === "trade:b")!;
  assert.equal(a.points, 100 + 50);
  assert.equal(b.points, 50 + 10, "the second fill starts where the first ended");
});

test("a later fill never changes an earlier fill's tier credit", () => {
  const tiers = [{ upToUsd: 100, mult: 1 }, { upToUsd: null, mult: 0 }];
  const first = scoreFills([fill({ id: "a", time: 1_700_000_000, baseDelta: 1, baseAfter: 1, liquidity: "maker" })], { ...weights, volumeTiers: tiers }, 1_700_000_000);
  const both = scoreFills([
    fill({ id: "a", time: 1_700_000_000, baseDelta: 1, baseAfter: 1, liquidity: "maker" }),
    fill({ id: "b", time: 1_700_000_500, baseDelta: 1, baseAfter: 2, liquidity: "maker" }),
  ], { ...weights, volumeTiers: tiers }, 1_700_000_500);
  assert.equal(first.find((r) => r.id === "trade:a")!.points, both.find((r) => r.id === "trade:a")!.points);
});

test("quoting both sides near mark earns, scaled by distance and capped per day", () => {
  const q = { pointsPerUsdMinute: 0.01, fullSpreadBps: 5, maxSpreadBps: 25, minUsdPerSide: 100, maxUsdPerSide: 1000, dailyCapPoints: 12 };
  const w = { ...weights, quote: q };
  const t = 1_700_006_400;
  const rows = scoreQuotes([
    { time: t, market: "SOL", mark: 100, bidPx: 99.96, askPx: 100.04, bidUsd: 500, askUsd: 800 },      // 4 bps: full rate on 500
    { time: t + 60, market: "SOL", mark: 100, bidPx: 99.85, askPx: 100.05, bidUsd: 500, askUsd: 500 },  // 15 bps: half rate
    { time: t + 120, market: "SOL", mark: 100, bidPx: 99.7, askPx: 100.01, bidUsd: 500, askUsd: 500 },  // 30 bps: nothing
    { time: t + 180, market: "SOL", mark: 100, bidPx: 99.99, askPx: null, bidUsd: 500, askUsd: 0 },      // one side: nothing
    { time: t + 240, market: "SOL", mark: 100, bidPx: 99.99, askPx: 100.01, bidUsd: 50, askUsd: 5000 },  // too small
    { time: t + 300, market: "SOL", mark: 100, bidPx: 99.99, askPx: 100.01, bidUsd: 5000, askUsd: 5000 }, // capped size, then day cap
    { time: t + 300, market: "SOL", mark: 100, bidPx: 99.99, askPx: 100.01, bidUsd: 5000, askUsd: 5000 }, // duplicate minute
  ], w);
  // 4 bps on $500: 5 · 15 bps: half of 5 · capped $1000 at full rate would be 10, the day cap leaves 4.5
  assert.deepEqual(rows.map((r) => Math.round(r.points * 100) / 100), [5, 2.5, 4.5]);
  assert.equal(scoreQuotes([], { ...weights }).length, 0);
});

test("two registered wallets trading with each other lose both sides", () => {
  const mine = [fill({ id: "m1", time: 1, baseDelta: 2, signature: "S", liquidity: "maker" }), fill({ id: "m2", time: 2, baseDelta: 1, signature: "T" })];
  const others = [
    { pubkey: "B", fill: fill({ id: "b1", time: 1, baseDelta: -2, signature: "S" }) },
    { pubkey: "C", fill: fill({ id: "c1", time: 2, baseDelta: 1, signature: "T" }) },     // same side: not a match
    { pubkey: "D", fill: fill({ id: "d1", time: 2, baseDelta: -0.5, signature: "T" }) },  // size differs: not a match
  ];
  const w = crossWalletWash(mine, others);
  assert.deepEqual([...w.mine], ["m1"]);
  assert.deepEqual(w.theirs, [{ pubkey: "B", id: "b1" }]);
  const rows = scoreFills(mine, { ...weights, dailyVolumeCapUsd: 1e9 }, 3, w.mine);
  assert.equal(rows.some((r) => r.id === "trade:m1"), false);
});

test("a hold across midnight is split by day for the cap", () => {
  const start = Date.UTC(2026, 10, 2, 22) / 1000;
  const rows = scoreFills([fill({ id: "o", time: start, baseDelta: 1, baseAfter: 1 })], { ...weights, holdDailyCapPoints: 1e9 }, start + 4 * 3600).filter((r) => r.kind === "hold");
  assert.equal(rows.length, 2);
  assert.ok(Math.abs(rows[0].points - 2) < 1e-9 && Math.abs(rows[1].points - 2) < 1e-9);
  assert.equal(rows[0].id, "hold:SOL:" + start, "the first segment keeps the old id");
});

test("weeks become final two days after they end", () => {
  const monday = epochStart("2026-W45");
  assert.equal(isFinal("2026-W45", monday + 8 * 86400), false);
  assert.equal(isFinal("2026-W45", monday + 9 * 86400), true);
});

test("maker round trips earn a quarter, and only up to the daily round-trip cap", () => {
  const w = { ...weights, dailyVolumeCapUsd: 10_000_000 };
  const one = scoreFills([
    fill({ id: "bid", time: 1_700_000_000, baseDelta: 1, baseAfter: 1, liquidity: "maker" }),
    fill({ id: "ask", time: 1_700_000_020, baseDelta: -1, baseAfter: 0, liquidity: "maker" }),
  ], w, 1_700_000_020).filter((r) => r.kind === "trade");
  const pts = one.reduce((a, r) => a + r.points, 0);
  assert.ok(Math.abs(pts - 200 * 0.25) < 1e-6, String(pts));

  // farming: 200 alternating maker fills of $10k each in one day
  const farm: Fill[] = [];
  for (let i = 0; i < 200; i++) {
    farm.push(fill({ id: "f" + i, time: 1_700_000_000 + i * 30, baseDelta: i % 2 ? -100 : 100, baseAfter: i % 2 ? 0 : 100, liquidity: "maker" }));
  }
  const farmed = scoreFills(farm, w, 1_700_010_000).filter((r) => r.kind === "trade").reduce((a, r) => a + r.points, 0);
  const honest = 2_000_000; // the same notional, held, at full maker rate
  assert.ok(farmed <= 25_000 * 0.25 + 1e-6, String(farmed));
  assert.ok(farmed < honest / 100);
});

test("netting is per subaccount: a buy in one and a sell in another do not cancel", () => {
  const w = { ...weights, dailyVolumeCapUsd: 1_000_000, makerRoundTrips: false };
  const split = scoreFills([
    fill({ id: "a", time: 1_700_000_000, baseDelta: 1, baseAfter: 1, liquidity: "maker", subaccount: 0 }),
    fill({ id: "b", time: 1_700_000_020, baseDelta: -1, baseAfter: -1, liquidity: "maker", subaccount: 97 }),
  ], w, 1_700_000_020).filter((r) => r.kind === "trade");
  assert.equal(split.length, 2);
  const same = scoreFills([
    fill({ id: "a", time: 1_700_000_000, baseDelta: 1, baseAfter: 1, liquidity: "maker", subaccount: 97 }),
    fill({ id: "b", time: 1_700_000_020, baseDelta: -1, baseAfter: 0, liquidity: "maker", subaccount: 97 }),
  ], w, 1_700_000_020).filter((r) => r.kind === "trade");
  assert.equal(same.length, 0);
});
