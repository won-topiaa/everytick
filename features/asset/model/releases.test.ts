import test from "node:test";
import assert from "node:assert/strict";
import { easternToUnix, indicator, mergeSchedule, parseBea, parseBlsIcs, parseFomc, parseFredCsv, printFor, reaction, stat, summarize, type Bar, type Past } from "./releases.ts";

const iso = (t: number) => new Date(t * 1000).toISOString().slice(0, 16);

test("easternToUnix: winter is UTC-5, summer UTC-4, and the change days are right", () => {
  assert.equal(iso(easternToUnix(2026, 1, 13, 8, 30)), "2026-01-13T13:30");
  assert.equal(iso(easternToUnix(2026, 7, 14, 8, 30)), "2026-07-14T12:30");
  assert.equal(iso(easternToUnix(2026, 3, 8, 8, 30)), "2026-03-08T12:30");      // clocks went forward at 2 am that day
  assert.equal(iso(easternToUnix(2026, 11, 1, 8, 30)), "2026-11-01T13:30");     // … and back that day
  assert.equal(iso(easternToUnix(2026, 12, 9, 14, 0)), "2026-12-09T19:00");
});

test("schedules: BLS calendar, BEA dates and the Fed's meeting page", () => {
  const ics = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "DTSTART;TZID=US-Eastern:20260210T083000", "SUMMARY:Consumer Price Index", "END:VEVENT",
    "BEGIN:VEVENT", "DTSTART;TZID=US-Eastern:20260605T083000", "SUMMARY:Employment Situation", "END:VEVENT",
    "BEGIN:VEVENT", "DTSTART;TZID=US-Eastern:20260605T100000", "SUMMARY:Metropolitan Area Employment and Unemployment (Monthly)", "END:VEVENT",
    "BEGIN:VEVENT", "DTSTART;TZID=US-Eastern:20260320T100000", "SUMMARY:Employment Situation of Veterans", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  assert.deepEqual(parseBlsIcs(ics).map((r) => [r.id, iso(r.time)]), [["cpi", "2026-02-10T13:30"], ["jobs", "2026-06-05T12:30"]]);
  const bea = { "Gross Domestic Product": { release_dates: ["2026-01-29T13:30:00+00:00", "2026-01-29T13:30:00+00:00"] }, "Personal Income and Outlays": { release_dates: ["2026-06-26T12:30:00+00:00"] }, "Gross Domestic Product by State and Personal Income by State": { release_dates: ["2026-03-27T14:00:00+00:00"] } };
  assert.deepEqual(mergeSchedule(parseBea(bea)).map((r) => [r.id, iso(r.time)]), [["gdp", "2026-01-29T13:30"], ["pce", "2026-06-26T12:30"]]);
  const row = (m: string, d: string) => `<div class="row fomc-meeting"><div class="fomc-meeting__month col-xs-5"><strong>${m}</strong></div> <div class="fomc-meeting__date col-xs-4">${d}</div></div>`;
  const html = `<h4><a id="1">2026 FOMC Meetings</a></h4>${row("January", "27-28")}${row("Apr/May", "30-1")}${row("June", "16-17*")}${row("August", "22 (unscheduled)")}<h4><a id="2">2025 FOMC Meetings</a></h4>${row("December", "9-10*")}`;
  assert.deepEqual(parseFomc(html).map((r) => iso(r.time)), ["2026-01-28T19:00", "2026-05-01T18:00", "2026-06-17T18:00", "2025-12-10T19:00"]);
});

test("printFor: month-over-month pace, payroll change, the Fed's decision, and the disrupted months", () => {
  const cpi = parseFredCsv("observation_date,CPIAUCSL\n2026-03-01,100\n2026-04-01,100.2\n2026-05-01,100.7\n2026-06-01,\n");
  const june = Date.UTC(2026, 5, 10, 12, 30) / 1000;          // June release = May data
  const p = printFor(indicator("cpi")!, june, cpi);
  assert.equal(p.value!.toFixed(2), "0.50"); assert.equal(p.previous!.toFixed(2), "0.20"); assert.equal(p.dir, "up");
  assert.equal(printFor(indicator("cpi")!, Date.UTC(2026, 6, 14, 12, 30) / 1000, cpi).value, null);      // June data not published in this file
  const jobs = parseFredCsv("d,PAYEMS\n2026-03-01,159000\n2026-04-01,159150\n2026-05-01,159200\n");
  assert.deepEqual(printFor(indicator("jobs")!, june, jobs), { value: 50, previous: 150, dir: "down" });
  const jolts = parseFredCsv("d,JTSJOL\n2026-03-01,7000\n2026-04-01,7400\n");
  assert.deepEqual(printFor(indicator("jolts")!, june, jolts), { value: 7.4, previous: 7, dir: "up" });
  const rate = parseFredCsv("d,DFEDTARU\n2026-09-15,4.25\n2026-09-16,4.25\n2026-09-17,4.00\n2026-10-27,4.00\n2026-10-29,4.00\n");
  assert.equal(printFor(indicator("fomc")!, Date.UTC(2026, 8, 16, 18) / 1000, rate).dir, "down");
  assert.equal(printFor(indicator("fomc")!, Date.UTC(2026, 9, 28, 18) / 1000, rate).dir, "flat");
  // late 2025: releases were merged and cancelled, so no figure is attached to them
  assert.equal(printFor(indicator("cpi")!, Date.UTC(2025, 10, 13, 13, 30) / 1000, parseFredCsv("d,x\n2025-09-01,1\n2025-10-01,2\n2025-08-01,1\n")).value, null);
  assert.deepEqual(printFor(indicator("gdp")!, june, cpi), { value: null, previous: null, dir: null });
});

test("reaction: measured from the bar that opens at the release, only for windows the bars can show", () => {
  const T = 1_800_000_000 - (1_800_000_000 % 900);
  const bars = (sec: number, n: number, f: (i: number) => number): Bar[] => Array.from({ length: n }, (_, i) => ({ time: T - sec * 2 + i * sec, open: f(i), high: f(i) + 1, low: f(i) - 1, close: f(i + 1) }));
  const five = bars(300, 60, (i) => 100 + i);            // +1 a bar; the bar at T opens at 102
  const r = reaction(five, 300, T)!;
  assert.equal(r[15]!.toFixed(3), ((105 / 102 - 1) * 100).toFixed(3));
  assert.equal(r[60]!.toFixed(3), ((114 / 102 - 1) * 100).toFixed(3));
  assert.equal(r[240]!.toFixed(3), ((150 / 102 - 1) * 100).toFixed(3));
  assert.deepEqual(Object.keys(reaction(bars(1800, 12, (i) => 100 + i), 1800, T)!), ["60", "240"]);      // half-hour bars cannot show 15 minutes
  assert.equal(reaction(five, 3600, T + 1800), null);          // a release at :30 does not start an hourly bar
  assert.equal(reaction(five.filter((b) => b.time !== T), 300, T), null);       // no bar at the release: not measured
  assert.equal(reaction(five.slice(0, 5), 300, T)![60], undefined);            // history ends before the hour is up
});

test("stat and summarize: typical move overall and by what the print did", () => {
  assert.deepEqual(stat([1, -2, 3]), { n: 3, avg: 2 / 3, medianAbs: 2, upPct: (2 / 3) * 100 });
  assert.equal(stat([]), null);
  const past: Past[] = [
    { time: 1, value: 0.4, previous: 0.2, dir: "up", moves: { BTC: { 60: -1.5 }, SPX: { 60: -0.6 } } },
    { time: 2, value: 0.1, previous: 0.4, dir: "down", moves: { BTC: { 60: 2 } } },
    { time: 3, value: 0.3, previous: 0.1, dir: "up", moves: { BTC: { 60: -0.5, 240: -1 } } },
    { time: 4, value: null, previous: null, dir: null, moves: { BTC: { 60: 0.2 } } },
  ];
  const s = summarize(past, "BTC");
  assert.deepEqual([s.all[60]!.n, s.up[60]!.n, s.down[60]!.n, s.flat[60]], [4, 2, 1, undefined]);
  assert.equal(s.up[60]!.avg, -1); assert.equal(s.up[60]!.upPct, 0); assert.equal(s.up[240]!.n, 1);
  assert.equal(summarize(past, "SPX").all[60]!.n, 1);
});
