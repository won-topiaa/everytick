import test from "node:test";
import assert from "node:assert/strict";
import { consolidateMetaPositions, planMetaClose, type PhoenixPosLike } from "./metaposition.ts";
import type { VenuePosition } from "./venuetrade.ts";

test("consolidateMetaPositions computes harmonic VWAP entry and strict nearestLiq (never averaged)", () => {
  const phx: PhoenixPosLike[] = [
    {
      symbol: "SOL", sub: 0, isolated: false, side: "long", size: 100, entry: 70, mark: 72,
      value: 7200, held: 720, pnl: 200, liq: 64.5, lev: 10,
    },
  ];
  const ext: VenuePosition[] = [
    {
      venue: "jupiter", id: "JupPos1111111111111111111111111111111111111", market: "So11111111111111111111111111111111111111112",
      symbol: "SOL", side: "long", sizeUsd: 10_000, collateralUsd: 1000, collateralToken: "SOL",
      entry: 71, mark: 72, liq: 66.2, pnlUsd: 140.8, leverage: 10,
    },
    {
      venue: "gmx", id: "GmxPos1111111111111111111111111111111111111", market: "GmxMkt1111111111111111111111111111111111111",
      symbol: "SOL", side: "long", sizeUsd: 5_000, collateralUsd: 500, collateralToken: "USDC",
      entry: 69.5, mark: 72, liq: 63.1, pnlUsd: 179.8, leverage: 10,
    },
  ];

  const metas = consolidateMetaPositions(phx, ext);
  assert.equal(metas.length, 1);
  const sol = metas[0];
  assert.equal(sol.symbol, "SOL");
  assert.equal(sol.side, "long");
  assert.equal(sol.legs.length, 3);
  assert.equal(sol.totalSizeUsd, 22_200);
  assert.equal(sol.totalCollateralUsd, 2220);
  assert.ok(Math.abs((sol.totalPnlUsd ?? 0) - 520.6) < 1e-6);

  // Harmonic VWAP entry = 22200 / (7200/70 + 10000/71 + 5000/69.5)
  const wantVwap = 22_200 / (7200 / 70 + 10_000 / 71 + 5000 / 69.5);
  assert.ok(Math.abs((sol.vwapEntry ?? 0) - wantVwap) < 1e-9);

  // Long safety invariant: nearestLiq MUST be max(64.5, 66.2, 63.1) = 66.2 (Jupiter)
  assert.equal(sol.nearestLiq, 66.2);
  assert.equal(sol.nearestLiqVenue, "jupiter");
});

test("consolidateMetaPositions takes min(liq) for short positions", () => {
  const ext: VenuePosition[] = [
    {
      venue: "jupiter", id: "JupS", market: "So1", symbol: "SOL", side: "short",
      sizeUsd: 4000, collateralUsd: 400, collateralToken: "USDC",
      entry: 72, mark: 71, liq: 78.5, pnlUsd: 55, leverage: 10,
    },
    {
      venue: "gmx", id: "GmxS", market: "Gmx1", symbol: "SOL", side: "short",
      sizeUsd: 4000, collateralUsd: 400, collateralToken: "USDC",
      entry: 72, mark: 71, liq: 76.9, pnlUsd: 55, leverage: 10,
    },
  ];
  const [sol] = consolidateMetaPositions([], ext);
  assert.equal(sol.nearestLiq, 76.9);
  assert.equal(sol.nearestLiqVenue, "gmx");
});

test("planMetaClose folds dust leg below Jupiter $10 minimum cleanly and preserves total target size", () => {
  const [meta] = consolidateMetaPositions(
    [{ symbol: "SOL", sub: 0, isolated: false, side: "long", size: 100, entry: 70, mark: 70, value: 7000, held: 700, pnl: 0, liq: 63, lev: 10 }],
    [{
      venue: "jupiter", id: "JupSmall", market: "So1", symbol: "SOL", side: "long",
      sizeUsd: 150, collateralUsd: 15, collateralToken: "SOL",
      entry: 70, mark: 70, liq: 64, pnlUsd: 0, leverage: 10,
    }],
  );

  // Closing 50% of total ($3,575): Jupiter remaining collateral would be $7.50 (< $10 min) -> fold Jupiter to 100% ($150)
  // and trim Phoenix close to $3,425 so total close stays $3,575.
  const plan = planMetaClose(meta, 0.5);
  assert.equal(plan.length, 2);
  const jup = plan.find((p) => p.leg.venue === "jupiter")!;
  const phx = plan.find((p) => p.leg.venue === "phoenix")!;
  assert.equal(jup.entirePosition, true);
  assert.equal(jup.foldedDust, true);
  assert.equal(jup.closeSizeUsd, 150);
  assert.ok(Math.abs(phx.closeSizeUsd + jup.closeSizeUsd - 3575) < 1e-6);
  assert.equal(phx.entirePosition, false);
});
