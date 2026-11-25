import test from "node:test";
import assert from "node:assert/strict";
import { crossLiquidationAfter, liquidationEstimate, maintenanceFraction } from "./liq.ts";

test("Phoenix maintenance is a share of initial margin", () => {
  assert.equal(maintenanceFraction({ maintenanceBps: 5000, maxLeverage: 25 }), 0.02);
  assert.equal(maintenanceFraction({ maintenanceBps: 5000, maxLeverage: 10 }), 0.05);
});

test("a long is liquidated below entry, a short above, at the maintenance level", () => {
  // 1916 SOL long at 88.19 with $50.9k collateral: ~3.3x, liquidated near 88.19·(1 − 1/3.3) / (1 − 0.02)
  const liq = liquidationEstimate({ size: 1916.36, entry: 88.19, mark: 88.3, maintenance: 0.02 }, 50_897.9)!;
  assert.ok(liq > 60 && liq < 64, String(liq));
  // at that price equity equals maintenance
  const equity = 50_897.9 + 1916.36 * (liq - 88.19);
  assert.ok(Math.abs(equity - 0.02 * 1916.36 * liq) < 1e-6);
  const short = liquidationEstimate({ size: -10, entry: 100, mark: 100, maintenance: 0.02 }, 200)!;
  assert.ok(short > 100 && short < 125, String(short));
  // another position's loss eats into the cushion
  const withLoss = liquidationEstimate({ size: 1916.36, entry: 88.19, mark: 88.3, maintenance: 0.02 }, 50_897.9, [{ size: 1, entry: 100_000, mark: 90_000, maintenance: 0.02 }])!;
  assert.ok(withLoss > liq);
  assert.equal(liquidationEstimate({ size: 0, entry: 1, mark: 1, maintenance: 0.02 }, 1), null);
});

test("cross liquidation after an order: hand cases", () => {
  const mm = () => 0.05;
  // $1,000 backing a new 10-unit long at 100 (5% maintenance): liquidated when 10·(p − 100) + 1000 = 0.05·10·p → p = 0
  assert.equal(crossLiquidationAfter({ symbol: "X", side: "long", base: 10, mark: 100, maintenance: 0.05 }, 1000, [], mm), null, "fully backed: no price liquidates it");
  // $100 backing it: 10·(p − 100) + 100 = 0.5·p → p = 900 / 9.5
  const long = crossLiquidationAfter({ symbol: "X", side: "long", base: 10, mark: 100, maintenance: 0.05 }, 100, [], mm);
  assert.ok(long != null && Math.abs(long - 900 / 9.5) < 1e-9);
  // the same as a short: 10·(100 − p) + 100 = 0.5·p → p = 1100 / 10.5
  const short = crossLiquidationAfter({ symbol: "X", side: "short", base: 10, mark: 100, maintenance: 0.05 }, 100, [], mm);
  assert.ok(short != null && Math.abs(short - 1100 / 10.5) < 1e-9);
  // an order that closes the position exactly leaves nothing to liquidate
  assert.equal(crossLiquidationAfter({ symbol: "X", side: "short", base: 10, mark: 100, maintenance: 0.05 }, 100, [{ symbol: "X", sub: 0, size: 10, entry: 90, mark: 100 }], mm), null);
  // another cross position that is losing brings the liquidation closer; an isolated one does not count
  const other = [{ symbol: "Y", sub: 0, size: 5, entry: 50, mark: 40 }, { symbol: "Z", sub: 3, size: 100, entry: 1, mark: 0.1 }];
  const withLoss = crossLiquidationAfter({ symbol: "X", side: "long", base: 10, mark: 100, maintenance: 0.05 }, 100, other, mm);
  // collateral 100 − 50 lost on Y − 0.05·5·40 kept for Y = 40 → p = 960 / 9.5
  assert.ok(withLoss != null && Math.abs(withLoss - 960 / 9.5) < 1e-9 && withLoss > long!);
});

test("cross liquidation after an order: the same figure the trade view worked out itself", () => {
  // the lines as they stood in the trade view before they were moved: the reference
  const before = (symbol: string, side: "long" | "short", base: number, mark: number, mm: number, collateral: number, positions: { symbol: string; sub: number; size: number; entry: number; mark: number | null }[], of: (s: string) => number) => {
    const existing = positions.find((p) => p.symbol === symbol && p.sub === 0);
    const newSize = (existing?.size || 0) + (side === "long" ? base : -base);
    if (newSize === 0) return null;
    const entry = existing && Math.sign(existing.size) === Math.sign(newSize) && Math.abs(newSize) > Math.abs(existing.size)
      ? (existing.entry * Math.abs(existing.size) + mark * base) / Math.abs(newSize)
      : existing && Math.sign(existing.size) === Math.sign(newSize) ? existing.entry : mark;
    let c = collateral;
    for (const o of positions) {
      if (o.sub !== 0 || o.symbol === symbol || o.mark == null) continue;
      c += o.size * (o.mark - o.entry) - of(o.symbol) * Math.abs(o.size) * o.mark;
    }
    const denom = newSize > 0 ? newSize * (1 - mm) : newSize * (1 + mm);
    const px = denom !== 0 ? (newSize * entry - c) / denom : NaN;
    return Number.isFinite(px) && px > 0 ? px : null;
  };
  let seed = 11;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const syms = ["A", "B", "C"];
  for (let i = 0; i < 2000; i++) {
    const positions = Array.from({ length: Math.floor(rnd() * 4) }, () => ({ symbol: syms[Math.floor(rnd() * 3)], sub: rnd() < 0.8 ? 0 : 2, size: (rnd() - 0.5) * 40, entry: 10 + rnd() * 200, mark: rnd() < 0.9 ? 10 + rnd() * 200 : null }));
    const side = rnd() < 0.5 ? "long" as const : "short" as const, base = rnd() * 30, mark = 10 + rnd() * 200, mm = 0.01 + rnd() * 0.1, collateral = rnd() * 3000;
    const of = (s: string) => (s === "A" ? 0.03 : s === "B" ? 0.05 : 0.1);
    assert.equal(crossLiquidationAfter({ symbol: "A", side, base, mark, maintenance: mm }, collateral, positions, of), before("A", side, base, mark, mm, collateral, positions, of), "case " + i);
  }
});
