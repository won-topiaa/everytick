import test from "node:test";
import assert from "node:assert/strict";
import { EXPLORER_TABS, SOLANA_MINT_RE, categoryCounts, compactCount, filterAndSortTokens, isExplorerTab, isLaunchpadTab, isSortKey, isSuspiciousRugMcap, mergeExplorerRows, stageBadge } from "./explorer.ts";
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

test("CEX Spot categories classify Blue Chip, DeFi, LST/Stables, and Memes accurately", () => {
  const jup = tok({ mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", mcap: 900_000_000, verified: true, launchpad: null });
  const jito = tok({ mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", symbol: "jitoSOL", name: "Jito Staked SOL", mcap: 2_000_000_000, verified: true, launchpad: null });
  const wif = tok({ mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", symbol: "WIF", name: "dogwifhat", mcap: 600_000_000, verified: true, launchpad: null });
  const freshMeme = tok({ mint: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", symbol: "CATZ", name: "Pump Cat", mcap: 80_000, launchpad: "pump.fun", stage: "new" });
  const pulse = { fresh: [freshMeme], stretch: [], migrated: [] };
  const trending = { trending: [wif], traded: [jup], verified: [jup, jito, wif] };

  assert.deepEqual(mergeExplorerRows("bluechip", pulse, trending).map((r) => r.symbol), ["WIF", "JUP", "jitoSOL"]);
  assert.deepEqual(mergeExplorerRows("defi", pulse, trending).map((r) => r.symbol), ["JUP"]);
  assert.deepEqual(mergeExplorerRows("lst", pulse, trending).map((r) => r.symbol), ["jitoSOL"]);
  assert.deepEqual(mergeExplorerRows("memes", pulse, trending).map((r) => r.symbol), ["WIF", "CATZ"]);
  const counts = categoryCounts(pulse, trending);
  assert.equal(counts.all, 4);
  assert.equal(counts.bluechip, 3);
  assert.equal(counts.defi, 1);
  assert.equal(counts.lst, 1);
  assert.equal(counts.memes, 2);
  assert.equal(isLaunchpadTab("bluechip"), false);
  assert.equal(isLaunchpadTab("memes"), true);
  assert.equal(SOLANA_MINT_RE.test(jup.mint), true);
  assert.equal(SOLANA_MINT_RE.test("SOL"), false);
  assert.equal(isExplorerTab("bluechip"), true);
  assert.equal(isExplorerTab("nope"), false);
  assert.equal(isSortKey("mcap"), true);
  assert.equal(isSortKey("bad"), false);
  assert.equal(compactCount(112480), "112.5K");
  assert.equal(compactCount(980), "980");
  const ghostXStock = tok({ mint: "GhostXStock11111111111111111111111111111111", symbol: "HPEx", name: "Hewlett Packard Enterprise xStock", mcap: 105_700_000_000, liquidity: 0, vol24h: 0.1, verified: true, launchpad: null });
  assert.equal(mergeExplorerRows("bluechip", pulse, { ...trending, verified: [ghostXStock] }).some((r) => r.symbol === "HPEx"), false);
});

test("rejects spoofed-MCap / dead-volume LaunchLab rug bait from Home explorer", () => {
  const buffett = tok({ mint: "Buffett111111111111111111111111111111111111", symbol: "BUFFETTCOIN", launchpad: "raydium-launchlab", mcap: 973_400_000_000, liquidity: 852, vol24h: 0, verified: false });
  const warren = tok({ mint: "Warren1111111111111111111111111111111111111", symbol: "WARREN", launchpad: "raydium-launchlab", mcap: 157_400_000_000, liquidity: 922, vol24h: 0, verified: false });
  const deadRug = tok({ mint: "HoodRug111111111111111111111111111111111111", symbol: "HOOD", launchpad: "pump.fun", price: null, mcap: null, liquidity: 0, vol24h: 28_000_000, change24h: -100, verified: false });
  const legit = tok({ mint: "Legit11111111111111111111111111111111111111", symbol: "BONK", launchpad: null, mcap: 1_500_000_000, liquidity: 18_000_000, vol24h: 45_000_000, verified: true });
  assert.equal(isSuspiciousRugMcap(buffett), true);
  assert.equal(isSuspiciousRugMcap(warren), true);
  assert.equal(isSuspiciousRugMcap(deadRug), true);
  assert.equal(isSuspiciousRugMcap(legit), false);
  const res = filterAndSortTokens([buffett, warren, deadRug, legit], { query: "", risk: "all", pad: null, namedPads: [], sortKey: "vol24h", sortDir: "desc" });
  assert.deepEqual(res.map((r) => r.symbol), ["BONK"]);
});
