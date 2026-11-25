import { test } from "node:test";
import assert from "node:assert/strict";
import { shapePools, viewPools } from "./lpyields.ts";

const row = (o: Record<string, unknown>) => ({ chain: "Solana", project: "raydium-amm", symbol: "WSOL-USDC", tvlUsd: 5e6, apy: 12, apyBase: 10, apyReward: 2, apyMean30d: 9, volumeUsd1d: 1e6, ilRisk: "yes", stablecoin: false, exposure: "multi", pool: "p1", poolMeta: "Concentrated - 0.04%", underlyingTokens: ["So1", "EPj"], ...o });

test("only Solana pools of two assets with $100k and a sane yield are kept, named as traders name them", () => {
  const pools = shapePools([row({}), row({ chain: "Ethereum", pool: "e" }), row({ exposure: "single", pool: "s" }), row({ tvlUsd: 5000, pool: "t" }), row({ outlier: true, pool: "o" }), row({ apy: 5e6, pool: "x" }),
    row({ project: "orca-dex", symbol: "USDC-USDT", stablecoin: true, ilRisk: "no", apy: 4, apyMean30d: 5, tvlUsd: 9e6, pool: "p2" })]);
  assert.deepEqual(pools.map((p) => p.id), ["p2", "p1"]);
  assert.equal(pools[1].pair, "SOL-USDC"); assert.equal(pools[1].venue, "Raydium"); assert.equal(pools[1].il, true);
  assert.deepEqual(viewPools(pools, "stable", "apy").map((p) => p.id), ["p2"]);
  assert.deepEqual(viewPools(pools, "all", "apy").map((p) => p.id), ["p1", "p2"]);      // by the 30-day mean: 9 over 5
  assert.deepEqual(viewPools(pools, "Orca", "tvl").map((p) => p.id), ["p2"]);
  assert.deepEqual(viewPools(pools, "sol", "tvl", "usdc").map((p) => p.id), ["p1"]);
  assert.deepEqual(shapePools(null), []);
});
