/**
 * What SOL posted as collateral on Phoenix counts for, in dollars: its value at SOL's price, less Phoenix's margin
 * discount. The discount grows with the trader's own balance along a line set in Phoenix's global configuration
 * (rise `spotCollateral.ts`):
 *
 *   retainedBps(b) = (10000 − minDiscountBps) − floor((maxDiscountBps − minDiscountBps) · min(b, maxGlobal) / maxGlobal)
 *   counted        = SOL · price · retainedBps / 10000
 *
 * Without this the ticket said "Available —" for a trader whose collateral is SOL (owner, 17 Nov: 0.2 SOL posted,
 * 0.17 USDC), so % buttons and the size slider had nothing to size from.
 * Rise prices it at the market's index price; the terminal has the mark, which sits within a few basis points of it.
 */
export interface SolMargin { minBps: number; maxBps: number; /** lamports */ maxGlobal: string }

export function retainedBps(lamports: bigint, m: SolMargin): number | null {
  const maxG = BigInt(m.maxGlobal || "0");
  if (maxG <= 0n || m.minBps < 0 || m.maxBps < m.minBps || m.maxBps > 10_000) return null;
  const b = lamports < maxG ? lamports : maxG;
  return 10_000 - m.minBps - Number((BigInt(m.maxBps - m.minBps) * b) / maxG);
}

/** Dollars SOL collateral counts for, or null when the price or the parameters are missing. */
export function solCollateralUsd(lamports: bigint, priceUsd: number | null, m: SolMargin | null): number | null {
  if (lamports <= 0n) return 0;
  if (!m || !(priceUsd && priceUsd > 0)) return null;
  const keep = retainedBps(lamports, m);
  if (keep == null) return null;
  return (Number(lamports) / 1e9) * priceUsd * (keep / 10_000);
}
