import test from "node:test";
import assert from "node:assert/strict";
import { canon, compare, fromJupiter, fromGmx, fromPhoenix, leadMarket, type Quote } from "./venues.ts";

const phoenix = fromPhoenix([
  { symbol: "SOL", mark: 82.5, funding: 0.00125, fundingInterval: 3600, openInterest: 40000, volume: 7_000_000, maxLeverage: 25 },
  { symbol: "GOLD", mark: 4020, funding: -0.002, fundingInterval: 3600, openInterest: 100, volume: 500_000, maxLeverage: 20 },
  { symbol: "SPY", mark: 746, funding: 0.001, fundingInterval: 3600, openInterest: 10, volume: 50_000, maxLeverage: 20 },
]);
const gmx = fromGmx([
  { symbol: "SOL", price: 82.6, ownPrice: true, fundingYearLong: 0.2628, oiUsd: 13_975_598, maxLeverage: 100 },
  { symbol: "XAU", price: 4033.9, ownPrice: true, fundingYearLong: 0.1095, oiUsd: 1_574_000, maxLeverage: 50 },
  { symbol: "NVDA", price: 211, ownPrice: false, fundingYearLong: 0.05, oiUsd: 0, maxLeverage: 20 },
]);
const jupiter = fromJupiter([{ symbol: "SOL", stats: { price: "82.55", volume: "212109691.66" } }, { symbol: "WBTC", stats: null }]);

test("every venue is brought to the same terms", () => {
  const sol = phoenix[0];
  assert.equal(Number(sol.fundingYear!.toFixed(4)), 0.1095);          // 0.00125 % an hour
  assert.equal(sol.oiUsd, 3_300_000);
  const p = gmx.find((q) => q.market === "SOL")!;
  assert.equal(p.fundingYear, 0.2628);
  assert.equal(p.maxLeverage, 100);
  assert.equal(p.vol24h, null, "GMX keeps no volume on chain");
  const nvda = gmx.find((q) => q.market === "NVDA")!;
  assert.equal(nvda.mark, null, "a price borrowed from our own book is not shown as theirs");
  assert.equal(nvda.oiUsd, null);
  assert.deepEqual(jupiter.map((q) => [q.market, q.fundingYear]), [["SOL", null]]);
});

test("the same market on three venues is one row: price gap, where funding is cheapest, the spread", () => {
  const rows = compare([...phoenix, ...gmx, ...jupiter]);
  const sol = rows.find((r) => r.symbol === "SOL")!;
  assert.deepEqual(sol.quotes.map((q) => q.venue).sort(), ["gmx", "jupiter", "phoenix"]);
  assert.equal(Number((sol.gap! * 1e4).toFixed(1)), 12.1);             // 82.6 over 82.5, in basis points
  assert.equal(sol.bestLong, "phoenix"); assert.equal(sol.bestShort, "gmx");
  assert.equal(Number(sol.spreadYear!.toFixed(4)), 0.1533);
  assert.equal(rows[0].symbol, "SOL", "busiest first");
});

test("names are matched only when the prices agree", () => {
  const rows = compare([...phoenix, ...gmx]);
  const gold = rows.find((r) => r.symbol === "GOLD")!;
  assert.equal(gold.quotes.length, 2, "XAU is GOLD: same thing, same price");
  assert.equal(gold.bestLong, "phoenix");                              // a long is paid there
  assert.ok(rows.find((r) => r.symbol === "SPY")!.quotes.length === 1);
  const far = compare([...phoenix, ...fromGmx([{ symbol: "SPY", price: 7460, ownPrice: true, fundingYearLong: 0.01, oiUsd: 1, maxLeverage: 20 }])]);
  assert.deepEqual(far.filter((r) => r.quotes.some((q) => q.market === "SPY")).map((r) => r.quotes.length), [1, 1], "the same name at a different price is another market");
  assert.equal(canon("sol-perp"), "SOL");
});

test("a row with one funded venue names no best side", () => {
  const rows = compare([...phoenix.slice(0, 1), ...jupiter]);
  assert.equal(rows[0].bestLong, null); assert.equal(rows[0].spreadYear, null);
});

test("a venue's card opens its busiest market that can be traded here", () => {
  const q = (venue: Quote["venue"], market: string, mark: number, vol24h: number | null, oiUsd: number | null): Quote => ({ venue, market, mark, fundingYear: 0.1, oiUsd, vol24h, maxLeverage: 10 });
  const rows = compare([
    q("phoenix", "SOL", 85, 4e6, 2e6), q("jupiter", "SOL", 85, 120e6, 50e6), q("gmx", "SOL", 85, null, 1.4e6),
    q("phoenix", "BTC", 74000, 5e6, 3e6), q("jupiter", "BTC", 74000, 30e6, 40e6), q("gmx", "BTC", 74000, null, 1.8e6),
    q("gmx", "DOGE", 0.1, null, 9e6),
  ]);
  const all = () => true;
  assert.equal(leadMarket(rows, "jupiter", all), "SOL");                  // by volume
  assert.equal(leadMarket(rows, "phoenix", all), "BTC");
  assert.equal(leadMarket(rows, "gmx", all), "DOGE");                     // no volume kept: by open interest
  assert.equal(leadMarket(rows, "gmx", (s) => s !== "DOGE"), "BTC");      // the busiest is not tradable here: the next one
  assert.equal(leadMarket(rows, "gmx", () => false), null);               // nothing tradable: no market to open
  assert.equal(leadMarket([], "jupiter", all), null);
});

test("Jupiter's hourly borrow percent becomes a yearly fraction per side", () => {
  const [q] = fromJupiter([{ symbol: "SOL", stats: { price: "73.8" }, pool: { longBorrowRatePercent: "0.0015", shortBorrowRatePercent: "0.0007" } }]);
  assert.ok(Math.abs(q.borrowYear!.long - 0.1314) < 1e-9);
  assert.ok(Math.abs(q.borrowYear!.short - 0.06132) < 1e-9);
  const [none] = fromJupiter([{ symbol: "SOL", stats: { price: "73.8" } }]);
  assert.equal(none.borrowYear, null);
});

test("1000x meme perp aliases (kPEPE / 1000BONK) match spot-unit venues when scaled prices agree", () => {
  const rows = compare([
    ...fromPhoenix([{ symbol: "kPEPE", mark: 0.012, funding: 0.001, fundingInterval: 3600, openInterest: 1000, volume: 100_000, maxLeverage: 10 }]),
    ...fromGmx([{ symbol: "PEPE", price: 0.00001205, ownPrice: true, fundingYearLong: 0.12, oiUsd: 50_000, maxLeverage: 10 }]),
  ]);
  const pepe = rows.find((r) => r.symbol === "PEPE");
  assert.ok(pepe);
  assert.equal(pepe.quotes.length, 2);
});
