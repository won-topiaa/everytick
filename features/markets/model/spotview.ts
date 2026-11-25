/**
 * The Spot page's lists, and which one it opens on.
 *
 * The page is where one finds a token to buy: the most traded, the trending, the verified, and the launches of
 * the last minutes. It used to be called Tokens and to open on the launches, so "spot" looked like a memecoin
 * board and nothing else. It opens on the most traded now, and on whatever list the trader chose last after that
 * (someone who snipes launches gets the launches).
 */
export type SpotView = "traded" | "trending" | "verified" | "pulse";
export const SPOT_VIEWS: readonly { key: SpotView; label: string }[] = [
  { key: "traded", label: "Top traded" },
  { key: "trending", label: "Trending" },
  { key: "verified", label: "Verified" },
  { key: "pulse", label: "Launches" },
];
export const SPOT_VIEW_KEY = "et-spot-view";
/** A stored choice, or the list a first visit opens on. */
export function spotView(stored: string | null | undefined): SpotView {
  return SPOT_VIEWS.some((v) => v.key === stored) ? (stored as SpotView) : "traded";
}
