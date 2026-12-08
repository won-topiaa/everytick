import { test } from "node:test";
import assert from "node:assert/strict";
import { gapPct, marketDays, releaseLines, stockLines, usSession, type ReleaseIndicator } from "./stock.ts";

const at = (iso: string) => Date.parse(iso);
const utc = (t: number) => new Date(t * 1000).toISOString().slice(0, 16) + "Z";

test("the US market's sessions in New York time, through daylight saving", () => {
  assert.equal(usSession(at("2026-12-03T15:00:00Z")).state, "regular");        // Thu 10:00 EST
  assert.equal(usSession(at("2026-12-03T12:00:00Z")).state, "pre-market");     // 07:00
  assert.equal(usSession(at("2026-12-03T22:00:00Z")).state, "after-hours");    // 17:00
  assert.equal(usSession(at("2026-12-04T02:00:00Z")).state, "closed");         // 21:00
  assert.equal(usSession(at("2026-07-06T13:30:00Z")).state, "regular");        // Mon 09:30 EDT
  assert.equal(usSession(at("2026-07-06T13:29:00Z")).state, "pre-market");
  const sat = usSession(at("2026-12-05T15:00:00Z"));
  assert.deepEqual([sat.state, sat.why, utc(sat.nextOpen)], ["closed", "weekend", "2026-12-07T14:30Z"]);
  const pre = usSession(at("2026-12-03T12:00:00Z"));
  assert.equal(utc(pre.nextOpen), "2026-12-03T14:30Z", "today's open when it is still ahead");
});

test("holidays and early closes by the NYSE's rules", () => {
  const thanks = usSession(at("2026-11-26T15:00:00Z"));
  assert.deepEqual([thanks.state, thanks.why, utc(thanks.nextOpen)], ["closed", "Thanksgiving", "2026-11-27T14:30Z"]);
  const friday = usSession(at("2026-11-27T18:30:00Z"));                       // 13:30, after the 13:00 close
  assert.deepEqual([friday.state, friday.why], ["after-hours", "early close at 13:00"]);
  assert.equal(usSession(at("2026-07-03T15:00:00Z")).why, "Independence Day", "July 4th on a Saturday closes Friday");
  assert.equal(usSession(at("2026-04-03T15:00:00Z")).why, "Good Friday");
  const y27 = marketDays(2027);
  assert.equal(y27.holidays.get("2027-12-24"), "Christmas", "Christmas on a Saturday closes Friday");
  assert.ok(!y27.early.has("2027-12-24"), "no early close on a holiday");
  assert.equal(y27.holidays.get("2027-06-18"), "Juneteenth");
  assert.equal(y27.holidays.get("2027-07-05"), "Independence Day");
  assert.equal(y27.holidays.get("2027-03-26"), "Good Friday");
  assert.ok(![...marketDays(2028).holidays.keys()].some((k) => k.startsWith("2027-12-31")), "a Saturday New Year is not moved back");
  assert.equal(marketDays(2028).holidays.has("2028-01-01"), false);
});

test("the token against the share, the multiplier, a pause and the issuer's notes", () => {
  assert.equal(gapPct(101, 100).toFixed(2), "1.00");
  const when = (t: number) => utc(t);
  const lines = stockLines(
    { issuer: "xStocks", ticker: "NVDA", company: "NVIDIA", multiplier: 1.0123, nextMultiplier: { value: 10.123, at: 1_797_000_000 }, paused: true, tokenPrice: 146.5, share: { price: 147.0, at: 1_796_306_400 } },
    usSession(at("2026-12-03T15:00:00Z")), when, at("2026-12-03T15:00:00Z"),
  ).join("\n");
  assert.match(lines, /US share market now: open \(regular session\), closes 2026-12-03T21:00Z\./);
  assert.match(lines, /Share NVDA latest price 147 at 2026-12-03T14:00Z .*the token is -0\.34% from it/);
  assert.match(lines, /multiplier on chain: 1\.012300 \(raised by reinvested dividends/);
  assert.match(lines, /PAUSED/);
  assert.match(lines, /multiplier changes to 10\.123000 at 2026-12-11T/);
  assert.match(lines, /Issuer: xStocks are issued by Backed Assets/);
  const none = stockLines({ issuer: null, ticker: null, company: null, multiplier: null, paused: false, tokenPrice: null, share: null }, usSession(at("2026-12-05T15:00:00Z")), when, at("2026-12-05T15:00:00Z")).join("\n");
  assert.match(none, /closed \(weekend\)/);
  assert.match(none, /not available/);
  assert.doesNotMatch(none, /Issuer:|PAUSED|multiplier/);
});

test("releases ahead and inside the chart period", () => {
  const now = at("2026-12-03T15:00:00Z"), s = now / 1000;
  const ind: ReleaseIndicator[] = [
    { name: "CPI", full: "Consumer Price Index", tier: 1, label: "CPI m/m", unit: "% m/m", digits: 2, next: s + 7 * 86_400, past: [{ time: s - 2 * 86_400, value: 0.35, previous: 0.65 }] },
    { name: "FOMC", full: "Fed rate decision", tier: 1, label: null, unit: "%", digits: 2, next: s + 40 * 86_400, past: [{ time: s - 30 * 86_400, value: 3.75, previous: 4 }] },
  ];
  const L = releaseLines(ind, now, s - 6 * 86_400, (t) => utc(t)).join("\n");
  assert.match(L, /next 14 days: CPI \(Consumer Price Index\) 2026-12-10T15:00Z\./);
  assert.match(L, /during the chart period: CPI 2026-12-01T15:00Z 0\.35 % m\/m \(previous 0\.65 % m\/m\)/);
  assert.doesNotMatch(L, /FOMC/, "outside both windows");
  assert.match(releaseLines([], now, null, (t) => utc(t)).join("\n"), /none scheduled/);
  // a period the user set that ended before the CPI release does not list it
  assert.doesNotMatch(releaseLines(ind, now, s - 6 * 86_400, (t) => utc(t), 14, s - 3 * 86_400).join("\n"), /during the chart period/);
});

test("a token with almost no liquidity gets no gap, its price may be stale", () => {
  const L = stockLines({ issuer: "Ondo", ticker: "NOW", company: "ServiceNow", multiplier: 5, paused: false, liquidity: 3, tokenPrice: 91.55, share: { price: 442.95, at: 1_796_306_400 } },
    usSession(Date.parse("2026-12-05T15:00:00Z")), (t) => String(t), Date.parse("2026-12-05T15:00:00Z")).join("\n");
  assert.match(L, /almost no pool liquidity/);
  assert.doesNotMatch(L, /% from it/);
  assert.match(L, /Next regular open/);
});
