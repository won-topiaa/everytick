/**
 * Pure deterministic weighted-average entry price & unrealized PnL accounting for Spot bags.
 */

export interface SpotLot {
  qty: number;
  costUsd: number;
  realizedUsd: number;
  updatedAt: number;
}

export function applySpotFill(
  prev: SpotLot | null | undefined,
  side: "buy" | "sell",
  qty: number,
  usdValue: number,
  now = Date.now(),
): SpotLot {
  const cur: SpotLot = prev
    ? { ...prev }
    : { qty: 0, costUsd: 0, realizedUsd: 0, updatedAt: now };
  if (!(qty > 0) || !Number.isFinite(usdValue) || usdValue < 0) return cur;

  if (side === "buy") {
    return {
      qty: cur.qty + qty,
      costUsd: cur.costUsd + usdValue,
      realizedUsd: cur.realizedUsd,
      updatedAt: now,
    };
  }

  // Sell: reduce cost basis proportionally by weighted average cost
  if (cur.qty <= 0) {
    return { qty: 0, costUsd: 0, realizedUsd: cur.realizedUsd, updatedAt: now };
  }
  const sold = Math.min(cur.qty, qty);
  const avg = cur.costUsd / cur.qty;
  const basisSold = avg * sold;
  const proceeds = qty > 0 ? usdValue * (sold / qty) : 0;
  const remQty = Math.max(0, cur.qty - sold);
  const remCost = remQty > 1e-12 ? Math.max(0, cur.costUsd - basisSold) : 0;
  return {
    qty: remQty > 1e-12 ? remQty : 0,
    costUsd: remCost,
    realizedUsd: cur.realizedUsd + (proceeds - basisSold),
    updatedAt: now,
  };
}

export function computeSpotPnl(
  lot: SpotLot | null | undefined,
  heldQty: number,
  livePriceUsd: number | null,
): { avgEntryUsd: number | null; unrealizedPnlUsd: number | null; unrealizedPnlPct: number | null } {
  if (!lot || !(lot.qty > 0) || !(lot.costUsd > 0) || !(heldQty > 0)) {
    return { avgEntryUsd: null, unrealizedPnlUsd: null, unrealizedPnlPct: null };
  }
  const avgEntryUsd = lot.costUsd / lot.qty;
  if (!(avgEntryUsd > 0) || !livePriceUsd || !(livePriceUsd > 0)) {
    return { avgEntryUsd, unrealizedPnlUsd: null, unrealizedPnlPct: null };
  }
  const unrealizedPnlUsd = (livePriceUsd - avgEntryUsd) * heldQty;
  const unrealizedPnlPct = ((livePriceUsd - avgEntryUsd) / avgEntryUsd) * 100;
  return { avgEntryUsd, unrealizedPnlUsd, unrealizedPnlPct };
}
