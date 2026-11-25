/**
 * Which screen an asset gets when its tab opens.
 *
 * A tab is not a bare chart and an order ticket: around them sit the things worth knowing about this kind of
 * asset, in the order they matter for it. A tokenized share leads with what it is and what options say; a
 * memecoin leads with who holds it. A panel that can never have data for the asset is not placed at all.
 *
 * The kind is decided only from facts someone checked: Ticking's reviewed identity (issuer, what it tracks,
 * category) and whether one of our perp markets belongs to the token (which is only ever claimed for a token
 * Jupiter has verified). A token nobody has reviewed is a memecoin as far as the screen is concerned, whatever it
 * calls itself.
 */
export type AssetKind = "share" | "preipo" | "crypto" | "meme-perp" | "meme";
/** risk, intel and activity are a launch's own questions: is it safe, who is behind it, who is trading it now */
export type PanelKey = "about" | "options" | "pools" | "lp" | "large" | "holders" | "whales" | "risk" | "intel" | "activity";

export interface AssetFacts {
  /** SOL itself: it has no holders list worth showing and nothing to swap it for */
  isSol: boolean;
  /** our perp market for this token, when it has one */
  perp: string | null;
  /** from Ticking's reviewed identity; all null for a token that is not on the list (or while it is unread) */
  issuer: string | null; underlying: string | null; category: string | null; name: string | null;
  /** where the token was launched, when it came off a launchpad */
  launchpad: string | null;
  /** the symbol whose option chain describes it, when one does */
  options: string | null;
}

export function assetKind(f: AssetFacts): AssetKind {
  if (f.issuer && f.underlying) return "share";
  if (f.issuer) return "preipo";
  if (f.perp || f.isSol) return f.category === "Memes" || f.launchpad ? "meme-perp" : "crypto";
  return "meme";
}

const ORDER: Record<AssetKind, PanelKey[]> = {
  share: ["about", "options", "pools", "large", "holders", "lp", "whales"],
  preipo: ["about", "pools", "large", "holders", "lp", "whales", "options"],
  crypto: ["options", "whales", "pools", "large", "lp", "about", "holders"],
  "meme-perp": ["risk", "holders", "intel", "activity", "pools", "large", "whales", "lp", "about", "options"],
  meme: ["risk", "holders", "intel", "activity", "pools", "large", "lp", "about"],
};

/** The panels under the chart, in order, without those that cannot have data for this asset. */
export function assetPanels(f: AssetFacts): PanelKey[] {
  return ORDER[assetKind(f)].filter((k) => (k === "options" ? !!f.options : k === "whales" ? !!f.perp : k === "holders" ? !f.isSol : true));
}

/**
 * What to search the news for, or null when no search would be about this asset. A share is its stock; a market
 * of ours is its ticker; a reviewed issue is its company (the issuer's own word taken off the name: "Anthropic
 * PreStocks" → "Anthropic"). An unreviewed token gets no news: its name is whatever its creator typed, and news
 * for that word would be news about something else.
 */
export function newsQuery(f: AssetFacts): string | null {
  if (f.issuer && f.underlying) return f.underlying;
  if (f.perp) return f.perp;
  if (f.isSol) return "SOL";
  if (!f.name) return null;
  if (!f.issuer) return f.name;
  const own = new Set(f.issuer.toLowerCase().split(/\s+/));
  const rest = f.name.split(/\s+/).filter((w) => !own.has(w.toLowerCase()) && !/^x?stocks?$/i.test(w)).join(" ").trim();
  return rest || f.name;
}
