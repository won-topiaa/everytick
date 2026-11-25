import { test } from "node:test";
import assert from "node:assert/strict";
import { closeAmount, closeWords, limitCloseWords, exitOutcome, exitProblem, priceIn, type ActPos } from "./posact.ts";

const long: ActPos = { symbol: "SOL", side: "long", size: 2.5, entry: 80, mark: 75, pnl: -12.5 };
const short: ActPos = { symbol: "BTC", side: "short", size: -0.013, entry: 68000, mark: 67000, pnl: 13 };

test("a part of a position is floored to the market's size step", () => {
  assert.equal(closeAmount(2.5, 0.5, 2), 1.25);
  assert.equal(closeAmount(2.5, 0.25, 1), 0.6);
  assert.equal(closeAmount(-0.013, 0.5, 3), 0.006);
  assert.equal(closeAmount(-0.013, 1, 3), 0.013);
  assert.equal(closeAmount(0.001, 0.25, 3), 0);
});

test("the button says what it closes, and what that takes at the mark", () => {
  assert.deepEqual(closeWords(long, 0.5, 2), { label: "Close 50%: 1.25 SOL at market", takes: -6.25, can: true });
  assert.equal(closeWords(long, 1, 2).label, "Close all: 2.5 SOL at market");
  assert.equal(closeWords(short, 1, 3).takes, 13);
  assert.deepEqual(closeWords({ ...short, size: -0.001 }, 0.25, 3), { label: "Too small to close in part", takes: null, can: false });
});

test("a typed price", () => {
  assert.equal(priceIn(""), null);
  assert.equal(priceIn(" 68,250.5 "), 68250.5);
  assert.equal(priceIn("$75"), 75);
  assert.ok(Number.isNaN(priceIn("abc")));
  assert.ok(Number.isNaN(priceIn("-3")));
});

test("exits are judged against the price now, for the side", () => {
  assert.equal(exitProblem(long, 90, 70), null);
  assert.equal(exitProblem(long, null, 70), null);
  assert.match(exitProblem(long, 74, null)!, /above the price now for a long/);
  assert.match(exitProblem(long, null, 76)!, /would close the position at once/);
  assert.equal(exitProblem(short, 60000, 70000), null);
  assert.match(exitProblem(short, 69000, null)!, /below the price now for a short/);
  assert.match(exitProblem(short, null, 66000)!, /above the price now for a short/);
  assert.match(exitProblem(long, null, null)!, /Type a take-profit or a stop/);
  assert.match(exitProblem(long, NaN, null)!, /not a price/);
  assert.equal(exitProblem({ ...long, mark: null }, 81, 79), null, "with no mark the entry is the reference");
});

test("what an exit would take or lose", () => {
  assert.equal(exitOutcome(long, 90), 25);
  assert.equal(exitOutcome(long, 70), -25);
  assert.ok(Math.abs(exitOutcome(short, 60000) - 104) < 1e-9);
});

test("a limit close rests on the far side of the mark and says what it takes there", () => {
  const long = { symbol: "SOL", side: "long" as const, size: 2, entry: 100, mark: 110, pnl: 20 };
  const w = limitCloseWords(long, 0.5, 2, 120);
  assert.equal(w.label, "Close 50%: sell 1 SOL at 120"); assert.equal(w.takes, 20); assert.equal(w.now, false);
  assert.equal(limitCloseWords(long, 1, 2, 105).now, true);          // below the mark: fills at once
  assert.equal(limitCloseWords(long, 1, 2, null).can, false);
  const short = { symbol: "SOL", side: "short" as const, size: -2, entry: 100, mark: 95, pnl: 10 };
  const s = limitCloseWords(short, 1, 2, 90);
  assert.equal(s.label, "Close all: buy 2 SOL at 90"); assert.equal(s.takes, 20); assert.equal(s.now, false);
});

test("a market that trades in hundreds (PUMP, kPEPE: −2 places) is worded, not thrown on", () => {
  const pump: ActPos = { symbol: "PUMP", side: "long", size: 125000, entry: 0.004, mark: 0.0042, pnl: 25 };
  assert.equal(closeAmount(125000, 0.5, -2), 62500);
  assert.equal(closeWords(pump, 0.5, -2).label, "Close 50%: 62,500 PUMP at market");
  assert.equal(closeWords(pump, 1, -2).can, true);
  assert.equal(limitCloseWords(pump, 0.25, -2, 0.0045).can, true);
});
