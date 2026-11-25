import { test } from "node:test";
import assert from "node:assert/strict";
import { ENOUGH, cut, cutWords, holdBand, hourBand, ideasFrom, lineFor, recordOf, tripsOf, weekWords, whatIfStop, whatIfWords, type RawFill, type Trip } from "./record.ts";

const f = (time: number, market: string, before: number, after: number, price: number, pnl = 0, fee = 0, type = "market", sub = 0): RawFill => ({ time, market, sub, price, before, after, pnl, fee, maker: false, type });
const trip = (market: string, side: "long" | "short", open: number, hold: number, pnl: number, o: Partial<Trip> = {}): Trip => ({ market, side, sub: 0, open, close: open + hold, entry: 100, exit: 100, size: 1, notional: 100, pnl, fees: 0, fills: 2, closedBy: "order", afterLossSec: null, ...o });

test("fills become trips: flat to flat, entries averaged, pnl after fees, a flip is two trips, an open one stays open", () => {
  const t = tripsOf([
    f(100, "SOL", 0, 2, 80, 0, 0.1), f(200, "SOL", 2, 4, 90, 0, 0.1), f(900, "SOL", 4, 0, 95, 40, 0.2, "stop_loss"),
    f(1000, "BTC", 0, -1, 60000), f(1100, "BTC", -1, 2, 59000, 1000, 5),            // short closed and a long opened by one fill
    f(50, "ETH", 0, 1, 2000, 0, 0, "limit", 3),                                       // another subaccount, still open
  ]);
  const sol = t.find((x) => x.market === "SOL")!;
  assert.equal(sol.side, "long"); assert.equal(sol.entry, 85); assert.equal(sol.exit, 95); assert.equal(sol.size, 4); assert.equal(sol.notional, 340);
  assert.ok(Math.abs(sol.pnl - 39.6) < 1e-9); assert.equal(sol.closedBy, "stop"); assert.equal(sol.close, 900); assert.equal(sol.fills, 3);
  const btc = t.filter((x) => x.market === "BTC");
  assert.deepEqual(btc.map((x) => [x.side, x.close]), [["short", 1100], ["long", null]]); assert.equal(btc[0].pnl, 995);
  assert.equal(t.find((x) => x.market === "ETH")!.close, null);
  assert.deepEqual(t.map((x) => x.open), [50, 100, 1000, 1100]);
});
test("what came right after a loss is marked by the gap from that loss; after a win it is not", () => {
  const t = tripsOf([f(0, "SOL", 0, 1, 100), f(100, "SOL", 1, 0, 90, -10), f(160, "SOL", 0, 1, 90), f(300, "SOL", 1, 0, 95, 5), f(400, "SOL", 0, 1, 95), f(500, "SOL", 1, 0, 96, 1)]);
  assert.deepEqual(t.map((x) => x.afterLossSec), [null, 60, null]);
});
test("a cut counts before it rates, and says itself in words; under ENOUGH the record says so", () => {
  const trips = [trip("SOL", "long", 0, 60, 50), trip("SOL", "long", 100, 60, -30), trip("SOL", "long", 200, 7200, -10), trip("BTC", "short", 300, 60, 20)];
  const c = cut("x", trips); assert.deepEqual([c.n, c.wins, c.pnl, c.avgWin, c.avgLoss], [4, 2, 30, 35, -20]);
  assert.equal(cutWords(c), "4 trades: 2 won, average win $35.00, average loss −$20.00, $30.00 in all"); assert.equal(cutWords(cut("x", [])), "no closed trades");
  const r = recordOf(trips); assert.equal(r.enough, false); assert.equal(ENOUGH, 20);
  assert.deepEqual(r.byMarket.map((m) => [m.key, m.n]), [["SOL", 3], ["BTC", 1]]); assert.deepEqual(r.byHold.map((m) => m.key), ["under 5 min", "1 to 24 hours"]);
  assert.equal(holdBand(299), "under 5 min"); assert.equal(holdBand(90000), "over a day"); assert.equal(hourBand(0, 540), "06 to 12");   // midnight UTC is 09:00 in Seoul
});
test("the ticket's line: this market and side when there are enough, right after a loss first, nothing when too few", () => {
  const six = Array.from({ length: 6 }, (_, i) => trip("SOL", "long", i * 1000, 60, i < 2 ? 10 : -5));
  assert.equal(lineFor(six, { market: "SOL", side: "long", now: 99999 }), "Your SOL longs: 6 trades: 2 won, average win $10.00, average loss −$5.00, −$0.00 in all.".replace("−$0.00", "$0.00"));
  assert.equal(lineFor(six, { market: "SOL", side: "short", now: 99999 }), "Your SOL trades: 6 trades: 2 won, average win $10.00, average loss −$5.00, $0.00 in all.");
  assert.equal(lineFor(six.slice(0, 5), { market: "SOL", side: "long", now: 99999 }), null); assert.equal(lineFor(six, { market: "ETH", side: "long", now: 99999 }), null);
  const soon = [...Array.from({ length: 6 }, (_, i) => trip("SOL", "long", i * 1000, 60, -5, { afterLossSec: 120 })), trip("BTC", "long", 9000, 60, -8)];
  assert.match(lineFor(soon, { market: "ETH", side: "long", now: 9060 + 180 })!, /^Your last trade closed at a loss 3 min ago\. Trades you opened within 10 min of a loss: 6 trades: 0 won/);
});
test("ideas for the board come from closed trades: a market traded and not shown, a bar that fits the hold", () => {
  const now = 40 * 86400, trips = Array.from({ length: 12 }, (_, i) => trip(i < 7 ? "HYPE" : "SOL", "long", now - (i + 1) * 3600, 240, 1));
  const ideas = ideasFrom(trips, { markets: ["SOL", "BTC"], frameSec: 3600 }, now);
  assert.deepEqual(ideas.map((x) => x.do), ["group", "frame"]); assert.match(ideas[0].why, /^You closed 7 HYPE trades/); assert.equal((ideas[1] as { sec: number }).sec, 60);
  assert.deepEqual(ideasFrom(trips, { markets: ["HYPE", "SOL"], frameSec: 60 }, now), []);
  assert.deepEqual(ideasFrom(trips, { markets: [], frameSec: null }, now, (s) => s !== "HYPE").map((x) => (x as { symbol: string }).symbol), ["SOL"]);
});
test("an idea tested on your own trades: a stop replayed on the bars between open and close; trades without bars are counted out", () => {
  const trips = [trip("SOL", "long", 1000, 600, 30, { entry: 100, notional: 1000 }), trip("SOL", "long", 5000, 600, -80, { entry: 100, notional: 1000 }), trip("SOL", "short", 9000, 600, 10, { entry: 100, notional: 1000 }), trip("OLD", "long", 10, 60, 5)];
  const bars = (t: Trip) => t.market === "OLD" ? null : t.open === 1000 ? [{ t: 1000, h: 101, l: 97 }, { t: 1300, h: 104, l: 100 }] : t.open === 5000 ? [{ t: 5000, h: 100, l: 91 }] : [{ t: 9000, h: 101, l: 98 }];
  const w = whatIfStop(trips, bars, 2);
  assert.deepEqual([w.tested, w.skipped, w.stopped, w.wouldHaveWon], [3, 1, 2, 1]); assert.equal(w.actual, -40); assert.equal(w.withRule, -20 - 20 + 10);
  assert.match(whatIfWords(w), /^With a 2% stop on each of 3 trades: 2 would have been stopped \(1 of those ended as wins without it\)\. Result −\$30\.00 against −\$40\.00 as traded\. 1 older trades were left out/);
  assert.match(whatIfWords(whatIfStop([], bars, 2)), /^There is no closed trade to replay yet/);
});
test("the week in plain sentences, from counts", () => {
  const now = 100 * 86400, t = [trip("SOL", "long", now - 3600, 60, 20), trip("SOL", "long", now - 7200, 60, 10), trip("BTC", "long", now - 9000, 60, -40), trip("BTC", "long", now - 9900, 60, -5)];
  const w = weekWords(t, now); assert.equal(w.length, 2); assert.match(w[0], /^This week: 4 trades: 2 won/); assert.match(w[1], /^Best market: SOL .*; worst: BTC /);
  assert.deepEqual(weekWords([], now), ["No trade closed in the last seven days."]);
});
