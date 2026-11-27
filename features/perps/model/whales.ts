/**
 * Pure validation & sanitization guards for Phoenix Whale tracking (features/perps/server/whales.ts).
 *
 * Prevents cold-boot unscaled `basePositionLots` (e.g. `baseLotsDecimals ?? 0` inflating a $388k BTC short
 * by 10,000x into "$3.88B" with `mark: null`) from ever entering live whale tables, long/short ratio bars,
 * leaderboards, liquidation maps, or persisted `whales.json`.
 */

export interface WhalePosLike {
  symbol: string;
  size: number;
  notional: number;
  entry: number;
  mark: number | null;
  pnl: number | null;
}

export interface WhaleLike<P extends WhalePosLike = WhalePosLike> {
  collateral: number;
  positions: P[];
  notional: number;
  pnl: number;
}

/**
 * Returns true iff a whale position has valid scaled numbers, a live mark price, and physically plausible
 * leverage relative to its margin collateral (allowing up to max(150x, 5 * marketMaxLeverage) so high-lev FX
 * accounts pass while 1000x-10000x lot-decimal scaling bugs are always rejected).
 */
export function isSaneWhalePos(pos: WhalePosLike, collateral: number, maxLeverage?: number | null): boolean {
  if (!pos || typeof pos.symbol !== "string" || !pos.symbol) return false;
  if (!Number.isFinite(pos.size) || pos.size === 0) return false;
  if (!Number.isFinite(pos.entry) || !(pos.entry > 0)) return false;
  if (!Number.isFinite(pos.notional) || !(pos.notional > 0)) return false;
  if (pos.mark == null || !Number.isFinite(pos.mark) || !(pos.mark > 0)) return false;
  if (Number.isFinite(collateral) && collateral > 10) {
    const capLev = Math.max(150, (maxLeverage && maxLeverage > 0 ? maxLeverage : 50) * 5);
    if (pos.notional > collateral * capLev) return false;
  }
  return true;
}

/** Sanitizes persisted whale records (e.g. from data/whales.json) and recomputes notional & pnl totals. */
export function sanitizeWhale<P extends WhalePosLike, W extends WhaleLike<P>>(w: W): W {
  const clean = (w.positions || []).filter((p) => isSaneWhalePos(p, w.collateral, 100));
  return {
    ...w,
    positions: clean,
    notional: clean.reduce((a, p) => a + p.notional, 0),
    pnl: clean.reduce((a, p) => a + (p.pnl || 0), 0),
  };
}
