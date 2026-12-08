import test from "node:test";
import assert from "node:assert/strict";
import { buildLpAddMap, classifyBot, computeAlphaEdge, filterWithShield } from "./antibot.ts";
import { normalizePulseToken } from "./trench.ts";

test("Anti-Bot Shield kills MC-pump wash bots, Dev-hoard bundles, Serial devs, Dead rugs, and Clones", () => {
  const devHoardBot = normalizePulseToken({
    mint: "Bot1", symbol: "BUY", name: "EVERYONE BUY", dev_pct: 79, devMints: 271, devMigrations: 164, holders: 6, mcap: 45_000,
  }, "stretch");
  const mcPumpBot = normalizePulseToken({
    mint: "Bot2", symbol: "PUMPBOT", name: "Pump Bot", dev_pct: 2, top10_pct: 20, holders: 8, mcap: 65_000, vol1h: 25_000, traders1h: 4, organic: 12,
  }, "migrated");
  const deadRug = normalizePulseToken({
    mint: "Bot3", symbol: "QOOMER", name: "Qoomer", price: null, change24h: -100, vol24h: 1_470_000, holders: 19,
  }, "live");
  const cleanReal = normalizePulseToken({
    mint: "Real1", symbol: "QTC", name: "Quantus", price: 63.3, mcap: 2_330_000, holders: 2800, dev_pct: 0, top10_pct: 19.9,
    vol5m: 95_000, vol1h: 350_000, buyUsd1h: 240_000, sellUsd1h: 110_000, buys1h: 1200, sells1h: 600, traders1h: 900,
    netBuyers5m: 24, organic: 82, mintRenounced: true, freezeRenounced: true,
  }, "migrated");
  const cloneSpam = normalizePulseToken({
    mint: "Clone1", symbol: "QTC", name: "Quantus", price: 0.01, mcap: 4_000, holders: 12, dev_pct: 1, top10_pct: 12, organic: 50,
  }, "migrated");

  assert.equal(classifyBot(devHoardBot, "balanced"), "devHoard");
  assert.equal(classifyBot(mcPumpBot, "balanced"), "mcPump");
  assert.equal(classifyBot(deadRug, "balanced"), "deadRug");
  assert.equal(classifyBot(cleanReal, "balanced"), null);

  const res = filterWithShield([devHoardBot, mcPumpBot, deadRug, cleanReal, cloneSpam], "balanced");
  assert.equal(res.clean.length, 1);
  assert.equal(res.clean[0].mint, "Real1");
  assert.equal(res.stats.blocked, 4);
  assert.equal(res.stats.reasons.devHoard, 1);
  assert.equal(res.stats.reasons.mcPump, 1);
  assert.equal(res.stats.reasons.deadRug, 1);
  assert.equal(res.stats.reasons.clone, 1);

  const lpMap = buildLpAddMap([
    { seq: 1, at: Date.now(), sig: "s1", kind: "add", dex: "Meteora DLMM", mint: "Real1", symbol: "QTC", usd: 14_200, poolUsd: 200_000 },
  ]);
  const edge = computeAlphaEdge(cleanReal, lpMap);
  assert.equal(edge.isClean, true);
  assert.equal(edge.isBreakout, true);
  assert.ok(edge.volAccel > 3);
  assert.ok(edge.badges.some((b) => b.label.startsWith("ACCEL")));
  assert.ok(edge.badges.some((b) => b.label.startsWith("LP +$14.2K")));
  assert.ok(edge.badges.some((b) => b.label === "+24 buyers"));
});
