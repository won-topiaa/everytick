import test from "node:test";
import assert from "node:assert/strict";
import { MAX_ROWS, poolSummary, shapePools } from "./pools.ts";

const M = "Pren1FvFX6J3E4kXhJuCiAD5aDmGEb7qJRncwA8Lkhw", USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", SOL = "So11111111111111111111111111111111111111112";
const pair = (id: string, dex: string, base: string, quote: string, quoteSym: string, liq: number | null, vol: number, labels: string[] = [], chain = "solana") =>
  ({ chainId: chain, dexId: dex, pairAddress: id, labels, baseToken: { address: base, symbol: "X" }, quoteToken: { address: quote, symbol: quoteSym }, liquidity: liq == null ? null : { usd: liq }, volume: { h24: vol }, priceUsd: "890.54" });
// the shape of the live answer for PreStocks' ANTHROPIC on 2026-11-11
const live = [
  pair("4QobaAdV", "raydium", M, USDC, "USDC", 911_575, 508_150, ["CLMM"]),
  pair("EZyszDEx", "meteora", M, SOL, "SOL", 107_807, 38_912, ["DLMM"]),
  pair("HX72xZ1C", "raydium", "ButtHole111", M, "ANTHROPIC", 88_303, 33_134, ["CLMM"]),
  pair("7Day9K3G", "raydium", "Ant1111", M, "ANTHROPIC", 63_984, 80_458, ["CPMM"]),
  pair("dust0001", "orca", M, SOL, "SOL", 12, 3),
  pair("noliq001", "pumpswap", M, SOL, "SOL", null, 40_000),
  pair("ethpair1", "uniswap", M, USDC, "USDC", 5_000_000, 1, [], "ethereum"),
  pair("4QobaAdV", "raydium", M, USDC, "USDC", 911_575, 508_150, ["CLMM"]), // listed twice
];

test("pools that are markets for the token are listed deepest first, with their share", () => {
  const b = shapePools(M, live, 1);
  assert.deepEqual(b.pools.map((p) => [p.dex, p.kind, p.against]), [["Raydium", "CLMM", "USDC"], ["Meteora", "DLMM", "SOL"], ["PumpSwap", null, "SOL"]]);
  assert.equal(b.totalUsd, 911_575 + 107_807 + 12);
  assert.equal(b.volume24hUsd, 508_150 + 38_912 + 40_000 + 3);
  assert.ok(Math.abs(b.pools[0].share - 911_575 / 1_019_394) < 1e-9);
  assert.equal(b.pools[2].share, 0); // traded but reports no liquidity: listed, counted as none
});
test("pools merely priced in the token are counted apart, never as its liquidity", () => {
  const b = shapePools(M, live);
  assert.deepEqual(b.quotedIn, { count: 2, liquidityUsd: 88_303 + 63_984 });
});
test("small markets stay expandable while other chains, duplicates and junk are dropped", () => {
  const b = shapePools(M, [...live, null, 7, { chainId: "solana" }, { chainId: "solana", pairAddress: "x", baseToken: null, liquidity: { usd: "lots" } }]);
  assert.equal(b.pools.length, 3);
  assert.deepEqual(b.rest.pools?.map(p => p.id), ["dust0001"]);
  assert.deepEqual(shapePools(M, "nonsense").pools, []);
  assert.deepEqual(shapePools(M, undefined).pools, []);
});
test("more pools than fit are summed into the rest", () => {
  const many = Array.from({ length: MAX_ROWS + 5 }, (_, i) => pair("pool" + i, "meteora", M, SOL, "SOL", 10_000 * (i + 1), 2_000, ["DLMM"]));
  const b = shapePools(M, many);
  assert.equal(b.pools.length, MAX_ROWS);
  assert.equal(b.rest.count, 5);
  assert.deepEqual(b.rest.pools?.map(pool => pool.id), ["pool4", "pool3", "pool2", "pool1", "pool0"]);
  assert.equal(new Set([...b.pools, ...b.rest.pools!].map(pool => pool.id)).size, many.length);
  assert.equal(b.rest.liquidityUsd, 10_000 * (1 + 2 + 3 + 4 + 5));
  assert.equal(b.pools[0].liquidityUsd, 10_000 * (MAX_ROWS + 5));
  assert.ok(Math.abs(b.pools.reduce((s, p) => s + p.share, 0) + b.rest.liquidityUsd / b.totalUsd - 1) < 1e-9);
});
test("the summary says how much, where, and how concentrated", () => {
  assert.equal(poolSummary(shapePools(M, live)), "$1.0M across 4 pools; 89% of it in one Raydium pool.");
  assert.equal(poolSummary(shapePools(M, [live[1]])), "$108K in a single pool on Meteora.");
  assert.equal(poolSummary(shapePools(M, [])), "No active pool has been reported for this token yet.");
});

test("a venue with an odd name, and pools with trading but no size reported", () => {
  const pair = (id: string, dexId: string, liq: number, vol: number) => ({ chainId: "solana", dexId, pairAddress: id, baseToken: { address: M, symbol: "X" }, quoteToken: { address: USDC, symbol: "USDC" }, liquidity: { usd: liq }, volume: { h24: vol } });
  const odd = shapePools(M, [pair("p1", "constructor", 5000, 10)]);
  assert.equal(odd.pools[0].dex, "Constructor");
  const blind = shapePools(M, [pair("p1", "raydium", 0, 5000), pair("p2", "orca", 0, 4000)]);
  assert.equal(poolSummary(blind), "2 pools trade this token; how much they hold is not reported.");
  assert.equal(poolSummary(shapePools(M, [pair("p1", "raydium", 0, 5000)])), "One pool on Raydium trades this token; how much it holds is not reported.");
});

test("Meteora DBC, DAMM v2, and Raydium LaunchLab keep distinct executable pool identities", () => {
  const b = shapePools(M, [pair("dbc", "meteoradbc", M, SOL, "SOL", null, 40), pair("damm", "meteora", M, SOL, "SOL", 6000, 2000, ["DYN2"]), pair("ray", "launchlab", M, SOL, "SOL", null, 44)]);
  assert.deepEqual(b.pools.map(p => [p.dex, p.kind]), [["Meteora", "DAMM v2"], ["Raydium", "LaunchLab"], ["Meteora", "DBC"]]);
  const curve = { id: "ray", dex: "Raydium", kind: "LaunchLab", quoteMint: SOL, against: "SOL", launchpad: "stonkfun" };
  const fallback = shapePools(M, [], 0, curve);
  assert.equal(fallback.pools[0].volumeReported, false);
  const same = shapePools(M, [pair("ray", "launchlab", M, SOL, "SOL", null, 44)], 0, curve);
  assert.equal(same.pools.length, 1);
  assert.equal(same.volume24hUsd, 44);
});
