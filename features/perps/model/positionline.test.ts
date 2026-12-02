import assert from "node:assert/strict";
import test from "node:test";
import { isMyLiqLine, isPositionLine, pnlWords, positionLabel, venueRoe } from "./positionline.ts";

test("pnlWords: the profit in dollars and the return on margin, as Binance shows them", () => {
  assert.equal(pnlWords(1.234, 0.054), "+$1.23 (+5.40%)");
  assert.equal(pnlWords(-0.15, -0.0084), "−$0.15 (−0.84%)");
  assert.equal(pnlWords(0, 0), "$0.00 (0.00%)");
  assert.equal(pnlWords(2.5, null), "+$2.50", "no margin known: the money only");
  assert.equal(pnlWords(null, 0.1), "", "no profit known: nothing");
  assert.equal(pnlWords(Number.NaN, 0.1), "");
});

test("positionLabel: side and size, the venue when it is another one, then the profit", () => {
  assert.equal(positionLabel({ side: "long", size: "0.003", pnl: 1.234, roe: 0.054 }), "Long 0.003 · +$1.23 (+5.40%)");
  assert.equal(positionLabel({ side: "short", size: "$178.29", venue: "GMX-Solana", pnl: -0.15, roe: -0.0084 }), "Short $178.29 · GMX-Solana · −$0.15 (−0.84%)");
  assert.equal(positionLabel({ side: "long", size: "1.5", pnl: null, roe: null }), "Long 1.5");
});

test("venueRoe: profit over the collateral the venue holds", () => {
  assert.equal(venueRoe(-0.15, 17.81)?.toFixed(4), "-0.0084");
  assert.equal(venueRoe(1, 0), null);
  assert.equal(venueRoe(null, 10), null);
});

test("isPositionLine: the position's own lines, not its orders", () => {
  for (const id of ["my-entry", "my-liq", "my-tp", "my-sl", "my-v:gmx:abc", "my-v:gmx:abc:tp"]) assert.equal(isPositionLine(id), true, id);
  for (const id of ["my-o:1", "my-otp:1", "draft", "tp", "mark"]) assert.equal(isPositionLine(id), false, id);
});

test("isMyLiqLine: one's liquidation lines on Phoenix and the other venues, nothing else", () => {
  for (const id of ["my-liq", "my-v:gmx:pos-1:liq", "my-v:jupiter:abc:liq"]) assert.equal(isMyLiqLine(id), true, id);
  for (const id of ["my-entry", "my-tp", "my-v:gmx:pos-1", "my-v:gmx:pos-1:tp", "liq", "draft"]) assert.equal(isMyLiqLine(id), false, id);
});
