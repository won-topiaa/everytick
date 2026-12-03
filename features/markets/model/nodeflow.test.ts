import test from "node:test";
import assert from "node:assert/strict";
import { buildFlowRows, buildSignalSummary, filterFlowRows } from "./nodeflow.ts";

test("buildFlowRows unifies Phoenix Perps and live Solana Spot flows with net flow math", () => {
  const rows = buildFlowRows({
    markets: [
      { symbol: "SOL", mark: 72.2, change: 2.5, volume: 18_000_000, oi: 12_000_000, category: "Crypto" },
      { symbol: "NVDA", mark: 142.5, change: 1.4, volume: 3_500_000, oi: 2_100_000, category: "Stocks" },
    ],
    sparks: { SOL: [70, 71, 72.2] },
    trending: [
      { mint: "MintBonk111", symbol: "BONK", price: 0.00002, vol1h: 2_000_000, buyUsd1h: 1_300_000, sellUsd1h: 700_000, buys1h: 400, sells1h: 210, traders1h: 150, launchpad: "pump", change1h: 9.4 },
    ],
    traded: [],
    whales: { positions: [{ symbol: "SOL", side: "long", notional: 500_000, pnl: 12_000, trader: "Whale1", short: "Whal…1", entry: 70, mark: 72.2 }] },
  });

  assert.equal(rows.length, 3);
  assert.equal(rows[0].symbol, "SOL");
  assert.ok(rows[0].netUsd > 0);

  const bonk = rows.find((r) => r.symbol === "BONK");
  assert.ok(bonk);
  assert.equal(bonk.netUsd, 600_000);
  assert.equal(bonk.venueShares[0].venue, "Pump");

  assert.equal(filterFlowRows(rows, "perps", null, "").length, 2);
  assert.equal(filterFlowRows(rows, "spot", null, "").length, 1);
  assert.equal(filterFlowRows(rows, "stocks", null, "").length, 1);
  assert.equal(filterFlowRows(rows, "all", "Pump", "").length, 1);
});

test("buildSignalSummary aggregates whale convergence, 8-cell heatmap, and trader scores", () => {
  const now = Math.floor(Date.now() / 1000);
  const sig = buildSignalSummary({
    positions: [
      { symbol: "SOL", side: "long", notional: 900_000, pnl: 45_000, trader: "T1", short: "T1…aa", entry: 70, mark: 73 },
      { symbol: "SOL", side: "short", notional: 200_000, pnl: -5_000, trader: "T2", short: "T2…bb", entry: 71, mark: 73 },
    ],
    allEvents: [
      { id: "e1", time: now - 120, kind: "open", trader: "T1", short: "T1…aa", symbol: "SOL", side: "long", notional: 500_000, delta: 500_000, price: 72 },
    ],
  });
  assert.equal(sig.assets.length, 1);
  assert.equal(sig.assets[0].whales, 2);
  assert.equal(sig.assets[0].netUsd, 700_000);
  assert.equal(sig.assets[0].heat.length, 8);
  assert.equal(sig.traders.length, 2);
  assert.ok(sig.traders[0].score >= 60 && sig.traders[0].score <= 100);
  assert.equal(sig.buckets.length, 16);
});
