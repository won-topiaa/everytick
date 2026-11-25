/**
 * Liquidation price estimate for one position inside an account that may hold others.
 *
 * equity(P) = collateral + size·(P − entry) + Σ other positions' P/L at mark − their maintenance
 * The position is liquidated where equity equals its own maintenance, mm·|size|·P.
 * Single-asset solution; the others are frozen at mark. Good to a few tenths of a percent, labelled
 * as an estimate wherever it is shown.
 */
export interface LiqInput { size: number; entry: number; mark: number | null; maintenance: number }

export function liquidationEstimate(target: LiqInput, collateralUsd: number, others: LiqInput[] = []): number | null {
  const s = target.size;
  if (!s || !(target.entry > 0)) return null;
  let c = collateralUsd;
  for (const o of others) {
    if (o.mark == null || !o.size) continue;
    c += o.size * (o.mark - o.entry) - o.maintenance * Math.abs(o.size) * o.mark;
  }
  const denom = s > 0 ? s * (1 - target.maintenance) : s * (1 + target.maintenance);
  if (denom === 0) return null;
  const px = (s * target.entry - c) / denom;
  return Number.isFinite(px) && px > 0 ? px : null;
}

/**
 * Phoenix quotes "maintenance" as a share of the initial margin: maintenance = maintenanceBps/1e4 of
 * 1/maxLeverage. SOL (25x, 50%) → 2% of notional.
 */
export function maintenanceFraction(m: { maintenanceBps?: number | null; maxLeverage?: number | null } | null | undefined): number {
  const share = (m?.maintenanceBps || 0) / 10_000;
  const lev = m?.maxLeverage && m.maxLeverage > 0 ? m.maxLeverage : 1;
  return share / lev;
}

export interface OpenPos { symbol: string; sub: number; size: number; entry: number; mark: number | null }

/**
 * Cross margin: where `symbol` would be liquidated after an order of `base` on `side` is added to what the
 * account already holds. The whole account backs the trade: free collateral, plus what the other cross positions
 * are up or down at their marks, less the margin they must keep. Isolated positions (sub ≠ 0) stand apart.
 * Null when the order would close the position exactly, or no positive price liquidates it.
 *
 * This is the estimate the order ticket shows before sending; it was worked out inside the trade view, and lives
 * here so the same figure is shown wherever the ticket is placed.
 */
export function crossLiquidationAfter(
  order: { symbol: string; side: "long" | "short"; base: number; mark: number; maintenance: number },
  collateral: number, positions: OpenPos[], maintenanceOf: (symbol: string) => number,
): number | null {
  const { symbol, side, base, mark, maintenance: mm } = order;
  const existing = positions.find((p) => p.symbol === symbol && p.sub === 0);
  const newSize = (existing?.size || 0) + (side === "long" ? base : -base);
  if (newSize === 0) return null;
  const same = !!existing && Math.sign(existing.size) === Math.sign(newSize);
  // adding to a position averages its entry; reducing keeps it; a new or flipped one enters at the mark
  const entry = existing && same && Math.abs(newSize) > Math.abs(existing.size)
    ? (existing.entry * Math.abs(existing.size) + mark * base) / Math.abs(newSize)
    : existing && same ? existing.entry : mark;
  let c = collateral;
  for (const o of positions) {
    if (o.sub !== 0 || o.symbol === symbol || o.mark == null) continue;
    c += o.size * (o.mark - o.entry) - maintenanceOf(o.symbol) * Math.abs(o.size) * o.mark;
  }
  const denom = newSize > 0 ? newSize * (1 - mm) : newSize * (1 + mm);
  const px = denom !== 0 ? (newSize * entry - c) / denom : NaN;
  return Number.isFinite(px) && px > 0 ? px : null;
}
