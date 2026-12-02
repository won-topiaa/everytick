import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CURATED_RECIPES, evaluateRecipe, type LivePrimeSnap } from "./recipes.ts";

const MOCK_MARKETS: LivePrimeSnap[] = [
  {
    symbol: "SPY",
    spotSymbol: "SPYx",
    mint: "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W",
    reserveId: "res-spy",
    priceUsd: 590,
    maxLongLeverage: 3.3,
    maxShortLeverage: 0,
    maxLongUsd: 1_230_000,
    maxShortUsd: 0,
    borrowRateLong: 0.05,
    borrowRateShort: null,
    supplyYield: 0.01,
  },
  {
    symbol: "JLP",
    spotSymbol: "JLP",
    mint: "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4",
    reserveId: "res-jlp",
    priceUsd: 4.1,
    maxLongLeverage: 4.9,
    maxShortLeverage: 0,
    maxLongUsd: 40_400_000,
    maxShortUsd: 0,
    borrowRateLong: 0.06,
    borrowRateShort: null,
    supplyYield: 0.22,
  },
  {
    symbol: "JITOSOL",
    spotSymbol: "JitoSOL",
    mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
    reserveId: "res-jito",
    priceUsd: 90,
    maxLongLeverage: 3.3,
    maxShortLeverage: 1.4,
    maxLongUsd: 25_000_000,
    maxShortUsd: 4_000_000,
    borrowRateLong: 0.05,
    borrowRateShort: 0.04,
    supplyYield: 0.075,
  },
];

describe("money-lego recipe engine", () => {
  it("validates every curated recipe sums cleanly to 100% allocation", () => {
    for (const r of CURATED_RECIPES) {
      const ev = evaluateRecipe(r, MOCK_MARKETS, 1000);
      assert.equal(ev.validAlloc, true, r.id);
      assert.equal(ev.totalAllocPct, 100, r.id);
    }
  });

  it("computes live net carry, leverage, and risk grade for JLP 2.0x Prime loop", () => {
    const jlp = CURATED_RECIPES.find((r) => r.id === "lego-jlp-prime")!;
    const ev = evaluateRecipe(jlp, MOCK_MARKETS, 500);
    assert.equal(ev.blendedLeverage, 2);
    // 0.22 * 2 - 0.06 * 1 = +0.38 (+38% net carry)
    assert.ok(Math.abs(ev.blendedNetApy - 0.38) < 1e-4);
    assert.equal(ev.riskGrade, "Moderate");
    assert.equal(ev.legs[0].notionalUsd, 1000);
  });

  it("caps excessive requested leverage to live pool max with a clear warning", () => {
    const ev = evaluateRecipe(
      { legs: [{ id: "x", kind: "prime", symbol: "SPY", side: "long", leverage: 10, allocationPct: 100 }] },
      MOCK_MARKETS,
      200,
    );
    assert.equal(ev.legs[0].effectiveLev, 3.3);
    assert.ok(ev.legs[0].warning?.includes("3.3×"));
    assert.equal(ev.riskGrade, "Elevated");
  });
});
