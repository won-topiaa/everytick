import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesVenue, poolMatch, poolVenue, netOutput, routeShare, validVenueLabel, type RouteLeg } from "./routeview.ts";
const leg = (label: string): RouteLeg => ({ swapInfo: { label, inputMint: "A", outputMint: "B" } });
test("venue restriction rejects missing routes and any hop outside the selection", () => {
  assert.equal(matchesVenue([], "Orca"), false);
  assert.equal(matchesVenue([leg("Orca"), leg("Orca")], "Orca"), true);
  assert.equal(matchesVenue([leg("Orca"), leg("Raydium")], "Orca"), false);
  for (const s of ["Meteora DLMM", "Saber (Decimals)", "Pump.fun Amm"]) assert.ok(validVenueLabel(s));
  for (const s of ["", "Orca,Raydium", "Orca\n", " A", null]) assert.equal(validVenueLabel(s), false);
});
test("route shares retain basis-point precision and missing shares stay unknown", () => {
  assert.equal(routeShare({ ...leg("A"), bps: 2550, percent: 26 }), "25.5%");
  assert.equal(routeShare({ ...leg("A"), percent: 100 }), "100%");
  assert.equal(routeShare(leg("A")), null);
});
test("net output takes the fixed SOL sell fee from both expected output and minimum", () => {
  const fee = { side: "sell", lamports: 7000 };
  assert.equal(netOutput("1000000", fee), "993000");
  assert.equal(netOutput("950000", fee), "943000");
  assert.equal(netOutput("890719925474099321", { ...fee, side: "buy" }), "890719925474099321");
  assert.equal(netOutput("5", fee), "0");
});

test("pool feed labels distinguish known programs and leave ambiguous variants unassigned", () => {
  assert.equal(poolVenue("Orca", "wp"), "Whirlpool");
  assert.equal(poolVenue("Orca", null), null);
  assert.equal(poolVenue("Raydium", "CPMM"), "Raydium CP");
  assert.equal(poolVenue("Raydium", "CLMM"), "Raydium CLMM");
  assert.equal(poolVenue("Meteora", "DLMM"), "Meteora DLMM");
  assert.equal(poolVenue("Meteora", "unknown"), null);
  assert.equal(poolVenue("PumpSwap", null), "Pump.fun Amm");
});

test("pool matches require an exact account and preserve incomplete route evidence", () => {
  const withId = (id: string): RouteLeg => ({ swapInfo: { ...leg("Raydium").swapInfo, ammKey: id } });
  assert.equal(poolMatch([withId("AbC"), leg("X")], "AbC"), "Uses selected pool");
  assert.equal(poolMatch([withId("abc")], "AbC"), "Routes through other pools");
  assert.equal(poolMatch([withId("abc"), leg("X")], "AbC"), "Pool address unavailable");
});

test("launch curves and Meteora DYN2 use their actual router labels", () => {
  assert.equal(poolVenue("Meteora", "DBC"), "Dynamic Bonding Curve");
  assert.equal(poolVenue("Meteora", "DYN2"), "Meteora DAMM v2");
  assert.equal(poolVenue("Raydium", "LaunchLab"), "Raydium Launchlab");
});
