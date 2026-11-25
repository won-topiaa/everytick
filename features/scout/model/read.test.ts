import { test } from "node:test";
import assert from "node:assert/strict";
import { factLines, plainRead, readable, tidy, type MarketFacts } from "./read.ts";

const px = (n: number) => n.toFixed(2);
const none: MarketFacts = { symbol: "SOL", mark: null, changePct: null, volumeUsd: null, fundingPct: null, fundingYearPct: null, whaleLongUsd: null, whaleShortUsd: null, liqBelowUsd: null, liqAboveUsd: null, nearestLiq: null, callWall: null, putWall: null, gammaFlip: null, expectedMove: null, headlines: [] };
const sol: MarketFacts = { ...none, name: "Solana", mark: 75.83, changePct: -3.74, volumeUsd: 41_200_000, fundingPct: 0.0013, fundingYearPct: 11.4, whaleLongUsd: 1_100_000, whaleShortUsd: 2_000_000, liqBelowUsd: 1_079_556, liqAboveUsd: 1_993_049, nearestLiq: { price: 74.59, side: "long", awayPct: 1.4 }, callWall: 100, putWall: 74, gammaFlip: null, expectedMove: 8.75, headlines: ["DTCC plans Solana expansion"] };

test("the model is given only the facts we have, in the language asked for", () => {
  const t = factLines(sol, px, "Korean");
  assert.match(t, /^Language: Korean\nMarket: SOL \(Solana\) perpetual/);
  assert.match(t, /Price: 75\.83, −3\.74% in 24h/);
  assert.match(t, /Large accounts tracked: \$1\.1M long, \$2\.0M short/);
  assert.match(t, /Nearest liquidation level: 74\.59 \(longs, 1\.4% away\)/);
  assert.match(t, /Options: call wall 100\.00, put wall 74\.00, expected move ±8\.75/);
  assert.ok(!/gamma flip/.test(t), "a level we do not have is not named");
  assert.match(t, /Funding: \+0\.0013% per interval \(\+11% a year\); longs pay shorts/);
  assert.equal(factLines({ ...none, mark: 5 }, px).split("\n").length, 3);
});

test("nothing is read from a market with no price, or with a price and nothing else", () => {
  assert.equal(readable(none), false);
  assert.equal(readable({ ...none, mark: 5 }), false);
  assert.equal(readable({ ...none, mark: 5, changePct: 1 }), true);
  assert.equal(plainRead(none, px), "");
});

test("without a model the same facts are said in fixed sentences", () => {
  const t = plainRead(sol, px);
  assert.match(t, /^SOL is at 75\.83, −3\.74% in 24 hours\./);
  assert.match(t, /Large accounts lean short: \$1\.1M long against \$2\.0M short\./);
  assert.match(t, /nearest liquidation level is 74\.59, 1\.4% away, where longs are closed out/);
  assert.match(t, /longs pay shorts/);
  assert.ok(!/buy|sell|should/i.test(t));
  assert.match(plainRead({ ...sol, whaleLongUsd: 5, whaleShortUsd: 5 }, px), /evenly split/);
  assert.match(plainRead({ ...sol, fundingPct: -0.01 }, px), /shorts pay longs/);
});

test("a model's answer is shown as one clean paragraph of a bounded length", () => {
  assert.equal(tidy("**SOL** is\n\n# down.  "), "SOL is down.");
  assert.equal(tidy(null), "");
  const long = "One sentence here. ".repeat(80);
  const cut = tidy(long, 200);
  assert.ok(cut.length <= 200 && cut.endsWith("."));
});
