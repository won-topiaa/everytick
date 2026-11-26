import test from "node:test";
import assert from "node:assert/strict";
import { canonicalPad, inPad, launchOrigin, padOptions, padSplit, OTHER, STONK_PLATFORM, BONK_PLATFORMS, MOONSHOT_PARTNER } from "./tokenpads.ts";

// /api/tokens/pulse on 2026-11-12 11:54 KST, the largest of its 40 launchpad counts and a few of the small ones
const live = { dex: 31578, "pump.fun": 69774, "raydium-launchlab": 861, "met-dbc": 7404, stonkfun: 2640, pumpswap: 920, "bags.fun": 202, "letsbonk.fun": 149, moonit: 89, Raydium: 70, moonshot: 34, Believe: 14 };

test("the day's launches: five segments and Other, adding to the whole", () => {
  const s = padSplit(live);
  assert.deepEqual(s.map((x) => x.key), ["pump.fun", "dex", "met-dbc", "stonkfun", "pumpswap", OTHER]);
  assert.deepEqual(s.map((x) => x.name), ["pump.fun", "No launchpad", "Meteora DBC", "stonk.fun", "PumpSwap", "Other"]);
  const total = Object.values(live).reduce((a, b) => a + b, 0);
  assert.equal(s.reduce((n, x) => n + x.count, 0), total);
  assert.ok(Math.abs(s.reduce((n, x) => n + x.share, 0) - 1) < 1e-9);
  assert.equal(Math.round(s[0].share * 100), 61);
  assert.equal(s[5].count, 861 + 202 + 149 + 89 + 70 + 34 + 14);
});

test("a launchpad under half a percent has no segment of its own even when there is room", () => {
  const s = padSplit({ "pump.fun": 1000, tiny: 3 });
  assert.deepEqual(s.map((x) => [x.key, x.count]), [["pump.fun", 1000], [OTHER, 3]]);
  assert.deepEqual(padSplit({}), []);
  assert.deepEqual(padSplit(null), []);
  assert.deepEqual(padSplit({ a: 0 }), []);
});

test("the filter: a named segment, no launchpad, and everything else", () => {
  const named = ["pump.fun", "dex", "met-dbc"];
  assert.equal(inPad("pump.fun", null, named), true);
  assert.equal(inPad("pump.fun", "pump.fun", named), true);
  assert.equal(inPad("met-dbc", "pump.fun", named), false);
  assert.equal(inPad(null, "dex", named), true, "straight to a pool");
  assert.equal(inPad("moonit", OTHER, named), true);
  assert.equal(inPad("pump.fun", OTHER, named), false);
});

test("a platform below the display cutoff stays selectable by its own name", () => {
  const choices = padOptions(live);
  assert.ok(choices.some(p => p.value === "raydium-launchlab" && p.label === "Raydium LaunchLab"));
  assert.equal(choices.length, Object.keys(live).length);
  assert.equal(canonicalPad("Stonk.fun"), "stonkfun");
  assert.equal(canonicalPad("Meteora DBC"), "met-dbc");
  assert.equal(canonicalPad("Raydium"), "Raydium");
  assert.equal(canonicalPad("Meteora DLMM"), "Meteora DLMM");
});

test("fresh metadata keeps the known partner when it supplies only the underlying protocol", () => {
  assert.equal(launchOrigin({ metaLaunchpad: "raydium-launchlab" }, "stonkfun"), "stonkfun");
  assert.equal(launchOrigin({ launchpad: "raydium-launchlab", partnerConfig: STONK_PLATFORM }), "stonkfun");
  assert.equal(launchOrigin({ metaLaunchpad: "raydium-launchlab" }), "raydium-launchlab");
  assert.equal(launchOrigin({ launchpad: "met-dbc" }, "stonkfun"), "met-dbc");
  assert.equal(launchOrigin({ launchpad: "raydium-launchlab", partnerConfig: [...BONK_PLATFORMS][0] }), "letsbonk.fun");
  assert.equal(launchOrigin({ launchpad: "met-dbc", partnerConfig: MOONSHOT_PARTNER }), "moonshot");
  assert.equal(launchOrigin({ id: "7diWJXVpcHBPTBARfy9TxwFQsPFBM8MVbGHd9LjCbonk", launchpad: "raydium-launchlab" }), "letsbonk.fun");
  assert.equal(launchOrigin({ id: "TBRIDGE111111111111111111111111111111116QBAGS" }), "bags.fun");
  assert.equal(launchOrigin({ id: "9pNPE1CU1bDjxVCzsnauYrD39Hx7AWjE1fZyFatFjupx", launchpad: "met-dbc" }), "jup-studio");
  assert.equal(launchOrigin({ launchpad: "met-dbc" }, "moonshot"), "moonshot");
  assert.equal(launchOrigin({}), null);
});
