import test from "node:test";
import assert from "node:assert/strict";
import { expiryChips, expiryDay, level, optionRows, optionSource, optionSummary } from "./optionspanel.ts";

// SOL on Deribit as our own /api/options returned it on 2026-11-11 (perp mark 84.05)
const sol = { spot: 83.355, callWall: 100, putWall: 82, flip: 92.24670795802056, major: "2026-11-27", maxPain: 101, move: 10.108195963411356, atmIv: 0.5829, pcOi: 0.7562781514160548 };
const expiries = [
  { exp: "2026-11-13", days: 1.8, atmIv: 0.6445, oi: 89220, maxPain: 93, move: 3.77 }, { exp: "2026-11-20", days: 8.8, atmIv: 0.5955, oi: 26790, maxPain: 88, move: 7.71 },
  { exp: "2026-11-27", days: 15.8, atmIv: 0.5829, oi: 180690, maxPain: 101, move: 10.11 }, { exp: "2026-12-25", days: 43.8, atmIv: 0.5981, oi: 557220, maxPain: 98, move: 17.27 },
];

test("the seven figures, measured from the price being traded", () => {
  assert.deepEqual(optionRows(sol, 84.05).map((r) => [r.key, r.label, r.value, r.note, r.tone]), [
    ["move", "Move priced in by 27 Nov", "±12.0%", "±10.11", ""],
    ["iv", "Implied volatility", "58.3%", "a year, at the money", ""],
    ["pc", "Puts per call", "0.76", "open interest", ""],
    ["pain", "Max pain", "101", "+20.2%", ""],
    ["call", "Call wall", "100", "+19.0%", "up"],
    ["put", "Put wall", "82", "−2.4%", "down"],
    ["flip", "Gamma flip", "92.25", "price is below it", ""],
  ]);
  // no perp price: the options' own underlying is the reference
  assert.equal(optionRows(sol, null)[0].value, "±12.1%");
  assert.equal(optionRows(sol, 0)[0].value, "±12.1%");
});

test("figures that are not there are left out", () => {
  const thin = { spot: 50, callWall: null, putWall: null, flip: null, major: null, maxPain: null, move: 0, atmIv: 0, pcOi: null };
  assert.deepEqual(optionRows(thin, 50), []);
  assert.equal(optionSummary(thin, 50), "The option chain has too little open interest to read.");
  const some = { ...thin, atmIv: 0.31, callWall: 55, move: 2 };
  assert.deepEqual(optionRows(some, 50).map((r) => r.key), ["move", "iv", "call"]);
  assert.equal(optionRows(some, 50)[0].label, "Move priced in");
  assert.equal(optionSummary(some, 50), "Options price a ±4.0% move. Most open interest: calls at 55.");
});

test("the sentence", () => {
  assert.equal(optionSummary(sol, 84.05), "Options price a ±12.0% move by 27 Nov. Price is below the gamma flip at 92.25: dealers' hedging adds to moves. Most open interest: calls at 100, puts at 82.");
  assert.equal(optionSummary({ ...sol, flip: 80 }, 84.05), "Options price a ±12.0% move by 27 Nov. Price is above the gamma flip at 80: dealers' hedging leans against moves. Most open interest: calls at 100, puts at 82.");
});

test("expiry chips: the busiest five at least a day away, with the headline one, in date order", () => {
  assert.deepEqual(expiryChips({ expiries, major: "2026-11-27" }), ["2026-11-13", "2026-11-20", "2026-11-27", "2026-12-25"]);
  const many = [...expiries, { exp: "2026-11-11", days: 0.3, atmIv: 1, oi: 9e9, maxPain: 1, move: 1 }, { exp: "2027-01-29", days: 79, atmIv: 0.6, oi: 300000, maxPain: 1, move: 1 }, { exp: "2027-03-26", days: 135, atmIv: 0.6, oi: 200000, maxPain: 1, move: 1 }];
  // same-day expiry left out; the least busy of six (20 Nov) dropped; the headline expiry always kept
  assert.deepEqual(expiryChips({ expiries: many, major: "2026-11-20" }), ["2026-11-13", "2026-11-20", "2026-11-27", "2026-12-25", "2027-01-29", "2027-03-26"]);
  assert.deepEqual(expiryChips({ expiries: [], major: null }), []);
});

test("levels and dates as text", () => {
  assert.deepEqual([level(100, 84), level(92.2467, 84), level(64250, 64000), level(187.5, 180), level(0.01234, 0.012), level(7, 7.3)], ["100", "92.25", "64,250", "187.5", "0.0123", "7.00"]);
  assert.equal(expiryDay("2026-11-27"), "27 Nov");
  assert.equal(expiryDay(null), "");
  assert.equal(expiryDay("soon"), "soon");
});

test("where it comes from", () => {
  const s = { venue: "Deribit", session: "24/7" as const, delayed: false, stale: false, proxy: false, ticker: "SOL_USDC" };
  assert.equal(optionSource(s), "Deribit");
  assert.equal(optionSource({ ...s, stale: true }), "Deribit, last known");
  assert.equal(optionSource({ ...s, venue: "Cboe", session: "open", delayed: true, ticker: "NVDA" }), "Cboe, 15 min delayed");
  assert.equal(optionSource({ ...s, venue: "Cboe", session: "closed", delayed: true, ticker: "GLD", proxy: true }), "GLD on Cboe, last session");
});
