/**
 * Points, season 1 (tested): counted from the fees each wallet has paid everytick — on swaps, on perps through
 * Jupiter and GMX (the treasury's transfers) and on Phoenix (our builder fee on the taker fills of orders sent
 * through us). The owner chose fees as the basis on 16 Nov 2026, for the reason the 11-11 review gave: a point costs
 * real money, so trading with yourself cannot make points for free, and every product counts the same way.
 *
 * Deterministic and replayable from the house ledger: the same fees always give the same points and ranks.
 */
export const POINTS_PER_FEE_USD = 100;

export interface PaidFee { wallet: string; at: number; feeUsd: number; kind: string }
export interface PointsRow { wallet: string; points: number; feesUsd: number; rank: number }
export interface Board { issued: number; wallets: number; top: PointsRow[]; of: Map<string, PointsRow> }

export function season(fees: PaidFee[], startMs: number, now: number, top = 10): Board {
  const by = new Map<string, number>();
  for (const f of fees) if (f.at >= startMs && f.at <= now && f.feeUsd > 0) by.set(f.wallet, (by.get(f.wallet) || 0) + f.feeUsd);
  // ranked by fees paid, then by wallet address so a tie always falls the same way
  const rows = [...by].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([wallet, usd], i) => ({ wallet, feesUsd: usd, points: Math.round(usd * POINTS_PER_FEE_USD), rank: i + 1 }));
  return { issued: rows.reduce((s, r) => s + r.points, 0), wallets: rows.length, top: rows.slice(0, top), of: new Map(rows.map((r) => [r.wallet, r])) };
}
