import { test } from "node:test";
import assert from "node:assert/strict";
import { busiestPools, wholeFrom } from "./tapepools.ts";

test("the pools that carry the trading are added, busiest first, quiet ones and the ones already there left out", () => {
  // WIF's pools on 16 Nov 2026 (24 h volume, DEX Screener)
  const pools = [{ id: "RAY", volume24hUsd: 167_327 }, { id: "ORCA", volume24hUsd: 78_734 }, { id: "o3", volume24hUsd: 174 }, { id: "o4", volume24hUsd: 467 }, { id: "MINT", volume24hUsd: 9e9 }, { id: "dead", volume24hUsd: 0 }];
  assert.deepEqual(busiestPools(["RAY"], pools, "MINT"), ["ORCA"]);
  assert.deepEqual(busiestPools([], pools.filter((p) => p.id !== "MINT"), "MINT"), ["RAY", "ORCA"]);
  assert.deepEqual(busiestPools(["a", "b", "c", "d", "e", "f"], pools, "MINT"), []);
  assert.deepEqual(busiestPools([], [{ id: "x", volume24hUsd: 50 }], "MINT"), []);
});

test("history is whole only from the latest cut-off of any list that came back full", () => {
  assert.equal(wholeFrom([{ full: false, oldestMs: 100 }, { full: false, oldestMs: 50 }], 50, false), null);
  assert.equal(wholeFrom([{ full: true, oldestMs: 900 }, { full: false, oldestMs: 50 }], 50, false), 900);
  assert.equal(wholeFrom([{ full: true, oldestMs: 900 }], 950, true), 950);
});
