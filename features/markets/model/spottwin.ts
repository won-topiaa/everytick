/**
 * Which token is a crypto perp's spot twin: what "Spot" in the head of JUP-PERP opens.
 *
 * A share has a rule of its own (a verified "xStock" named after the ticker). A crypto perp had none, so its head
 * had no Spot button. The rule here is deliberately narrow, because a wrong twin sends a trader to buy the wrong
 * token:
 *  - the token is on Jupiter's verified list;
 *  - its ticker is the perp's symbol, exactly;
 *  - it has real liquidity ($50,000 pooled, the floor shares use);
 *  - its price is within 3% of the perp's mark. Two different assets do not share a ticker and a price; without
 *    a mark to compare against there is no twin.
 * Of the tokens that pass, the most liquid. The price and liquidity are checked again every time the list is
 * served, so a twin that drifts or drains stops being offered.
 *
 * Not covered: SOL (it is what spot orders are paid in; its tab trades the perp), and the perps quoted per
 * thousand (kPEPE, kBONK, kSHIB), whose mark is not the token's price.
 */
export interface TwinToken { id: string; symbol?: string | null; isVerified?: boolean | null; usdPrice?: number | null; liquidity?: number | null }

export const TWIN_MIN_LIQUIDITY = 50_000, TWIN_MAX_GAP = 0.03;
const NO_TWIN = new Set(["SOL"]);

/** whether a twin is looked for at all */
export function wantsTwin(symbol: string): boolean {
  return !!symbol && !NO_TWIN.has(symbol) && !/^k[A-Z]/.test(symbol);
}

export function isTwin(t: TwinToken | null | undefined, symbol: string, mark: number | null | undefined): boolean {
  if (!t || t.isVerified !== true || !wantsTwin(symbol)) return false;
  if ((t.symbol || "").trim().toLowerCase() !== symbol.toLowerCase()) return false;
  if (!((t.liquidity || 0) >= TWIN_MIN_LIQUIDITY)) return false;
  const px = t.usdPrice;
  if (!(px && px > 0) || !(mark && mark > 0)) return false;
  return Math.abs(px / mark - 1) <= TWIN_MAX_GAP;
}

export function pickTwin<T extends TwinToken>(symbol: string, mark: number | null | undefined, rows: T[]): T | null {
  return (Array.isArray(rows) ? rows : []).filter((t) => isTwin(t, symbol, mark)).sort((a, b) => (b.liquidity || 0) - (a.liquidity || 0))[0] || null;
}
