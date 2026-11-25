import { test } from "node:test";
import assert from "node:assert/strict";
import { joinVenues } from "./perplist.ts";

const canon = (s: string) => (s === "WBTC" ? "BTC" : s).toUpperCase();

test("a market of ours carries the other venues that list it; nothing is listed twice", () => {
  const { also, elsewhere } = joinVenues(["BTC", "SOL", "NVDA"], [
    { venue: "jupiter", symbol: "SOL", price: 83, maxLeverage: 100.9 }, { venue: "gmx", symbol: "SOL", price: 83.1, maxLeverage: 100 },
    { venue: "gmx", symbol: "WBTC", price: 73600 }, { venue: "gmx", symbol: "WBTC", price: 73601 }, { venue: "phoenix", symbol: "BTC" },
  ], canon);
  assert.deepEqual(also.SOL.map((t) => t.label + (t.maxLeverage ? " " + t.maxLeverage + "×" : "")), ["Jupiter 100×", "GMX 100×"]);
  assert.deepEqual(also.BTC.map((t) => [t.venue, t.symbol]), [["gmx", "WBTC"]], "the venue's own spelling is kept for the link");
  assert.equal(also.NVDA, undefined);
  assert.deepEqual(elsewhere, []);
});

test("a market only other venues list is one row with each of them on it, deepest first", () => {
  const { elsewhere } = joinVenues(["BTC"], [
    { venue: "gmx", symbol: "EURUSD", name: "EUR/USD", price: 1.108, oiUsd: 2_000_000, maxLeverage: 100 },
    { venue: "jupiter", symbol: "EURUSD", price: 1.109, oiUsd: 500_000 },
    { venue: "gmx", symbol: "XAG", name: "Silver", price: 51.4, oiUsd: 9_000_000 },
  ], canon);
  assert.deepEqual(elsewhere.map((r) => [r.symbol, r.name, r.price, r.oiUsd, r.tags.map((t) => t.label).join("+")]), [
    ["XAG", "Silver", 51.4, 9_000_000, "GMX"], ["EURUSD", "EUR/USD", 1.108, 2_500_000, "GMX+Jupiter"],
  ]);
});
