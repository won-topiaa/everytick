import assert from "node:assert/strict";
import test from "node:test";
import { everytickPnl, markAtFromBars, readPhxFills, readPhxFunding, readPhxTransfers, utcDayStart, type EtPnlInput } from "./etpnl.ts";

const H = 3_600_000, D = utcDayStart(Date.UTC(2026, 11, 1, 11, 0));
const close = (a: number, b: number, e = 1e-6) => Math.abs(a - b) < e;

test("utcDayStart: 00:00 UTC of the day, as on Binance", () => {
  assert.equal(D, Date.UTC(2026, 11, 1));
  assert.equal(utcDayStart(Date.UTC(2026, 11, 1, 23, 59)), Date.UTC(2026, 11, 1));
});

test("Phoenix's pages: fills, funding and transfers in base units and dollars", () => {
  const fills = readPhxFills({ data: [{ signature: "s1", timestamp: "2026-12-01T11:33:36Z", marketSymbol: "UNI", baseLotsBefore: "19.3", virtualQuoteLotsBefore: "-95.521755", realizedPnl: "-0.000656", fees: "0.01" }, { signature: "", marketSymbol: "X" }] });
  assert.deepEqual(fills, [{ sig: "s1", t: Date.parse("2026-12-01T11:33:36Z"), symbol: "UNI", baseBefore: 19.3, vqBefore: -95.521755, realized: -0.000656, fee: 0.01 }]);
  assert.deepEqual(readPhxFunding({ events: [{ timestamp: "2026-12-01T11:00:00Z", symbol: "ORE", fundingPayment: "3.650460" }] }), [{ t: Date.parse("2026-12-01T11:00:00Z"), symbol: "ORE", usd: 3.65046 }]);
  assert.deepEqual(readPhxTransfers({ data: [{ eventType: "withdrawal", amount: 70000000000, timestamp: "2026-11-24T16:50:55Z" }, { eventType: "deposit", amount: 5_000_000, timestamp: "2026-11-24T10:00:00Z" }] }).map((x) => x.usd), [-70000, 5]);
});

const base = (): EtPnlInput => ({
  now: D + 11 * H, dayStart: D,
  routed: new Set(["s1", "s2", "s3"]),
  fills: [
    // a BTC long of 0.01 opened at 60,000 yesterday, half closed at 61,000 today; a SOL short of 10 at 150 yesterday
    { sig: "s1", t: D - 10 * H, symbol: "BTC", baseBefore: 0, vqBefore: 0, realized: 0, fee: 0.1 },
    { sig: "s2", t: D + 1 * H, symbol: "BTC", baseBefore: 0.01, vqBefore: -600, realized: 5, fee: 0.05 },
    { sig: "s3", t: D - 5 * H, symbol: "SOL", baseBefore: 0, vqBefore: 0, realized: 0, fee: 0.02 },
    // an ETH fill not sent through everytick: not counted
    { sig: "x", t: D + 2 * H, symbol: "ETH", baseBefore: 0, vqBefore: 0, realized: 40, fee: 1 },
  ],
  funding: [
    { t: D - 3 * H, symbol: "BTC", usd: -0.2 }, { t: D + 3 * H, symbol: "BTC", usd: -0.1 },
    { t: D + 1 * H, symbol: "ETH", usd: -5 }, { t: D - 20 * H, symbol: "SOL", usd: 1 },
  ],
  transfers: [{ t: D - 30 * H, usd: 1000 }, { t: D - 20 * H, usd: -300 }, { t: D + 2 * H, usd: 500 }],
  phoenix: [{ symbol: "BTC", base: 0.005, mark: 62000, pnl: 10 }, { symbol: "SOL", base: -10, mark: 140, pnl: 100 }, { symbol: "ETH", base: 1, mark: 3000, pnl: 77 }],
  phoenixEquity: 1310,
  venues: [
    { id: "g1", venue: "gmx", symbol: "BTC", side: "long", sizeUsd: 1000, collateralUsd: 100, entry: 60000, pnlUsd: 1000 * (62000 / 60000 - 1) },
    { id: "j1", venue: "jupiter", symbol: "SOL", side: "short", sizeUsd: 500, collateralUsd: 50, entry: 145, pnlUsd: -3, openedAt: D + H },
  ],
  markAtDayStart: (s) => ({ BTC: 60500, SOL: 145 } as Record<string, number>)[s] ?? null,
});

test("Phoenix: everytick fills, funding since the first one, and the open positions in those markets", () => {
  const r = everytickPnl(base());
  assert.equal(r.since, D - 10 * H);
  assert.ok(close(r.phoenix.realized, 5) && close(r.phoenix.fees, 0.17) && close(r.phoenix.funding, -0.3) && close(r.phoenix.unrealized, 110));
  assert.ok(close(r.phoenix.all, 114.53));
  // today: BTC 4.95 taken + 5 more unrealised (0.01 at 60,500 was worth 5; 0.005 at 62,000 is 10), SOL 50, funding -0.1
  assert.ok(close(r.phoenix.today, 59.85), String(r.phoenix.today));
});

test("venues: open positions' unrealised profit, and its change since 00:00 (all of it when opened today)", () => {
  const r = everytickPnl(base());
  assert.ok(close(r.venues.all, 1000 * (62000 / 60000 - 1) - 3));
  assert.ok(close(r.venues.today, 1000 * (62000 / 60000 - 1) - 1000 * (60500 / 60000 - 1) - 3));
});

test("returns: all-time over the money at work, today over the worth at 00:00 and what was added", () => {
  const r = everytickPnl(base());
  // the largest net deposit was 1,200 (1,000 − 300 + 500), with 150 of venue collateral
  assert.equal(r.capital, 1350);
  assert.ok(close(r.allPct!, r.all / 1350));
  // at 00:00: Phoenix 1,310 − 59.85 − 500 put in today; the GMX long's 100 + 8.33; then 500 deposited and 50 into the new short
  assert.ok(close(r.dayBase!, 1310 - 59.85 - 500 + 100 + 1000 * (60500 / 60000 - 1) + 500 + 50, 1e-6));
  assert.ok(close(r.todayPct!, r.today / r.dayBase!));
});

test("nothing traded through everytick: nothing counted", () => {
  const r = everytickPnl({ ...base(), routed: new Set(), venues: [] });
  assert.equal(r.all, 0); assert.equal(r.today, 0); assert.equal(r.since, null);
  assert.equal(r.allPct, null); assert.equal(r.capital, null);
});

test("the mark at 00:00 UTC: the open of the hour that starts then, else the close of the last hour before", () => {
  const s = D / 1000;
  const bars = [{ time: s - 7200, open: 1, close: 2 }, { time: s - 3600, open: 2, close: 3 }, { time: s, open: 3.1, close: 4 }];
  assert.equal(markAtFromBars(bars, D), 3.1);
  assert.equal(markAtFromBars(bars.slice(0, 2), D), 3);
  assert.equal(markAtFromBars([], D), null);
  assert.equal(markAtFromBars([{ time: s + 3600, open: 5, close: 6 }], D), null);
});
