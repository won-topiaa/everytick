import test from "node:test";
import assert from "node:assert/strict";
import { isTapeFilter, planTapeShards } from "./tapeshard.ts";

test("shards watched mints and pools across multiple filters without silent 1000-key drop", () => {
  const entries = Array.from({ length: 350 }, (_, i) => ({
    mint: `Mint${i}`,
    pools: [`PoolA${i}`, `PoolB${i}`, `PoolC${i}`, `PoolD${i}`],
    listeners: i < 50 ? 2 : 0,
    touched: 1000 + i,
  }));
  // 350 * 5 = 1750 keys -> should fit in 2 shards (1000 + 750) with zero overflow
  const plan = planTapeShards(entries, 7, 1000);
  assert.equal(plan.shards.length, 2);
  assert.equal(plan.shards[0].name, "tape_0");
  assert.equal(plan.shards[1].name, "tape_1");
  assert.ok(plan.shards[0].keys.length <= 1000);
  assert.ok(plan.shards[1].keys.length <= 1000);
  assert.equal(plan.watchedMints, 350);
  assert.equal(plan.watchedKeys, 1750);
  assert.deepEqual(plan.overflowMints, []);
});

test("prioritizes tapes with live listeners and reports overflow explicitly", () => {
  const entries = [
    { mint: "IdleOld", pools: ["P1", "P2"], listeners: 0, touched: 10 },
    { mint: "LiveHot", pools: ["P3", "P4"], listeners: 3, touched: 5 },
    { mint: "IdleNew", pools: ["P5", "P6"], listeners: 0, touched: 20 },
  ];
  // 2 shards * 3 keys = 6 keys capacity -> LiveHot (3) and IdleNew (3) fit; IdleOld overflows
  const plan = planTapeShards(entries, 2, 3);
  assert.equal(plan.shards.length, 2);
  assert.deepEqual(plan.shards[0].keys, ["LiveHot", "P3", "P4"]);
  assert.deepEqual(plan.shards[1].keys, ["IdleNew", "P5", "P6"]);
  assert.deepEqual(plan.overflowMints, ["IdleOld"]);
});

test("deduplicates shared pools across mints and matches shard filter names", () => {
  const plan = planTapeShards([
    { mint: "M1", pools: ["SharedPool"], listeners: 1, touched: 2 },
    { mint: "M2", pools: ["SharedPool"], listeners: 1, touched: 1 },
  ], 7, 1000);
  assert.equal(plan.watchedKeys, 3);
  assert.deepEqual(plan.shards[0].keys, ["M1", "SharedPool", "M2"]);
  assert.equal(isTapeFilter("tape"), true);
  assert.equal(isTapeFilter("tape_0"), true);
  assert.equal(isTapeFilter("tape_6"), true);
  assert.equal(isTapeFilter("wallets"), false);
});
