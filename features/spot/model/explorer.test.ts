import test from "node:test";
import assert from "node:assert/strict";
import { EXPLORER_TABS, filterAndSortTokens, mergeExplorerRows, stageBadge } from "./explorer.ts";
import type { Token } from "../server/tokens.ts";

function tok(over: Partial<Token>): Token {
  return {
    mint: over.mint || "Mint111111111111111111111111111111111111111",
    name: over.name || "Sample",
    symbol: over.symbol || "SMP",
    icon: null,
    decimals: 6,
    dev: null,
    launchpad: over.launchpad ?? "pump.fun",
    program: "spl",
    createdAt: over.createdAt ?? 1_700_000_000_000,
    graduatedAt: over.graduatedAt ?? null,
    graduatedPool: null,
    price: over.price ?? 0.001,
    mcap: over.mcap ?? 100_000,
    fdv: over.mcap ?? 100_000,
    liquidity: over.liquidity ?? 25_000,
    holders: over.holders ?? 200,
    change5m: over.change5m ?? 4.5,
    change1h: over.change1h ?? 12.0,
    change24h: over.change24h ?? 40.0,
    vol5m: 5000,
    vol1h: 25000,
    vol24h: over.vol24h ?? 150_000,
    buys1h: 40,
    sells1h: 20,
    traders1h: 35,
    netBuyers5m: 8,
    organic: 80,
    organicLabel: "high",
    verified: over.verified ?? false,
    dev_pct: over.dev_pct ?? 1.2,
    top10_pct: over.top10_pct ?? 18,
    devMints: 1,
    devMigrations: 1,
    mintRenounced: true,
    freezeRenounced: true,
    socials: {},
    curve: over.curve ?? null,
    risk: over.risk ?? 15,
    flags: [],
    stage: over.stage ?? "live",
  };
}

test("unified explorer merges feeds without duplicate mints and preserves bonding curve metadata", () => {
  const aTrending = tok({ mint: "MINT_A", symbol: "ALPHA", vol24h: 900_000, curve: null });
  const aPulse = tok({ mint: "MINT_A", symbol: "ALPHA", vol24h: 0, curve: 0.86, stage: "stretch" });
  const bFresh = tok({ mint: "MINT_B", symbol: "BETA", vol24h: 12_000, stage: "new", curve: 0.35 });
  const merged = mergeExplorerRows("all", { fresh: [bFresh], stretch: [aPulse], migrated: [] }, { trending: [aTrending], traded: [] });
  assert.equal(merged.length, 2);
  assert.equal(merged[0].mint, "MINT_A");
  assert.equal(merged[0].vol24h, 900_000);
  assert.equal(merged[0].curve, 0.86);
  assert.equal(merged[1].mint, "MINT_B");
  assert.equal(EXPLORER_TABS[0].key, "all");
});

test("explorer filters by search query, risk, launchpad, and sorts numerically", () => {
  const rows = [
    tok({ mint: "M1", symbol: "PEPE", name: "Pepe Sol", mcap: 5_000_000, vol24h: 2_000_000, risk: 12, launchpad: "pump.fun" }),
    tok({ mint: "M2", symbol: "BONK", name: "Bonk Dog", mcap: 900_000_000, vol24h: 50_000_000, risk: 5, launchpad: "letsbonk.fun", verified: true }),
    tok({ mint: "M3", symbol: "RUG", name: "Bad Coin", mcap: 20_000, vol24h: 5_000, risk: 82, launchpad: "pump.fun" }),
  ];

  const cleanSorted = filterAndSortTokens(rows, { query: "", risk: "clean", pad: null, namedPads: ["pump.fun", "letsbonk.fun"], sortKey: "mcap", sortDir: "desc" });
  assert.deepEqual(cleanSorted.map((r) => r.symbol), ["BONK", "PEPE"]);

  const onlyPump = filterAndSortTokens(rows, { query: "", risk: "all", pad: "pump.fun", namedPads: ["pump.fun", "letsbonk.fun"], sortKey: "risk", sortDir: "asc" });
  assert.deepEqual(onlyPump.map((r) => r.symbol), ["PEPE", "RUG"]);

  const searchHit = filterAndSortTokens(rows, { query: "m2", risk: "all", pad: null, namedPads: [], sortKey: "default", sortDir: "desc" });
  assert.deepEqual(searchHit.map((r) => r.symbol), ["BONK"]);
  assert.equal(stageBadge(rows[1]).label, "Verified");
});
