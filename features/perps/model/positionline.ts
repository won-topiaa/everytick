/**
 * The words on one's own position line on the chart (owner, 30 Nov 2026: "like Binance, show my position and its
 * return on the chart, and let me turn it on and off"). Binance puts the size and the unrealized profit, in money and
 * as a share of the margin, on the line at the entry price; so does this: "Long 0.003 · +$1.23 (+5.40%)". A position
 * on another venue (Jupiter Perps, GMX-Solana) is sized in dollars, as its row in Positions is, and says where it is.
 */
import { pctFromFrac, usd } from "../../../lib/format.ts";

/** "+$1.23 (+5.40%)": the profit and, when the margin is known, the return on it; "" when nothing is known */
export function pnlWords(pnl: number | null | undefined, roe: number | null | undefined): string {
  if (pnl == null || !Number.isFinite(pnl)) return "";
  const money = (pnl > 0 ? "+" : pnl < 0 ? "−" : "") + usd(Math.abs(pnl));
  return roe == null || !Number.isFinite(roe) ? money : money + " (" + pctFromFrac(roe) + ")";
}

/** the line's label: side, size, [venue], profit and return */
export function positionLabel(o: { side: "long" | "short"; size: string; venue?: string | null; pnl: number | null | undefined; roe: number | null | undefined }): string {
  return [(o.side === "long" ? "Long " : "Short ") + o.size, o.venue || "", pnlWords(o.pnl, o.roe)].filter(Boolean).join(" · ");
}

/** the return of a position on another venue: its profit over the collateral it holds */
export function venueRoe(pnlUsd: number | null | undefined, collateralUsd: number | null | undefined): number | null {
  return pnlUsd != null && Number.isFinite(pnlUsd) && collateralUsd != null && collateralUsd > 0 ? pnlUsd / collateralUsd : null;
}

/** the chart lines that are the position (its entry, liquidation estimate and exits), which "My position" turns off */
/**
 * One's own liquidation lines (useMyLines: the Phoenix position's "my-liq", another venue's "my-v:<venue>:<id>:liq"),
 * which the chart's Layers → "My liq" shows and hides (owner, 2 Dec 2026: "let me turn My liq on and off").
 */
export function isMyLiqLine(id: string): boolean {
  return id === "my-liq" || (id.startsWith("my-v:") && id.endsWith(":liq"));
}

export function isPositionLine(id: string): boolean {
  return id === "my-entry" || id === "my-liq" || id === "my-tp" || id === "my-sl" || id.startsWith("my-v:");
}
