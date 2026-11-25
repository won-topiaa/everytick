import { test } from "node:test";
import assert from "node:assert/strict";
import { earningsDate, earningsSoon, sectorsOf, usSession } from "./sectors.ts";

test("companies fall into their sectors in a fixed order; an unknown ticker is Other; an empty sector is not named", () => {
  const got = sectorsOf(["AAPL", "NVDA", "ZZZZ", "SPY"]);
  assert.deepEqual(got.map((g) => g.name), ["AI & Semis", "Big Tech", "Indexes & bonds", "Other"]);
  assert.deepEqual(got[3].symbols, ["ZZZZ"]);
  assert.deepEqual(sectorsOf([]), []);
  assert.deepEqual(sectorsOf(["SPCX"]), [{ name: "Industrials", symbols: ["SPCX"] }]);
});
test("the US session: regular hours on a weekday, closed at the weekend", () => {
  assert.equal(usSession(new Date("2026-11-11T15:00:00Z")).tone, "open");    // Wednesday 10:00 ET
  assert.equal(usSession(new Date("2026-11-14T15:00:00Z")).tone, "closed");  // Saturday
  assert.match(usSession(new Date("2026-11-11T15:00:00Z")).until, /^closes in /);
});
test("who reports in the next two weeks, soonest first; a date long past is next year's", () => {
  const now = new Date("2026-11-14T12:00:00Z");
  const rows = [{ k: "a", earnings: "Earnings Dec 23" }, { k: "b", earnings: "Earnings Nov 17" }, { k: "c", earnings: null }, { k: "d", earnings: "Earnings Nov 20" }, { k: "e", earnings: "Earnings soon" }];
  assert.deepEqual(earningsSoon(rows, now).map((r) => r.k), ["b", "d"]);
  assert.equal(earningsDate("Earnings Feb 3", now)!.getFullYear(), 2027);
  assert.equal(earningsDate("Earnings Nov 17", now)!.getFullYear(), 2026);
  assert.equal(earningsDate(null, now), null);
});
