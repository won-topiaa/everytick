/**
 * Pre-IPO company tokens (PreStocks) and the collectibles token, as rows the Stocks page can show.
 *
 * Anyone can mint a token called "Anthropic PreStocks" — and people do. A row is only kept when Jupiter marks it
 * verified AND tags it as one of PreStocks' own, so a copy with the same name never appears here.
 */
export interface PreIpoToken { mint: string; symbol: string; company: string; icon: string | null; price: number | null; change24h: number | null; liquidity: number; volume24h: number; mcap: number | null; holders: number }
interface Raw { id?: string; name?: string; symbol?: string; icon?: string; isVerified?: boolean | null; tags?: string[] | null; usdPrice?: number | null; liquidity?: number | null; mcap?: number | null; holderCount?: number | null; stats24h?: { priceChange?: number; buyVolume?: number; sellVolume?: number } | null }

// Nasdaq began trading ANT on 19 November 2026. Phoenix and PreStocks keep their original instrument IDs.
export function isLegacyPreIpo(symbol?: string, mint?: string): boolean {
  return symbol?.trim().toUpperCase() === "ANTHROPIC" || mint === "Pren1FvFX6J3E4kXhJuCiAD5aDmGEb7qJRncwA8Lkhw";
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const row = (t: Raw, company: string): PreIpoToken => ({
  mint: String(t.id), symbol: String(t.symbol || "?"), company, icon: t.icon || null, price: num(t.usdPrice), change24h: num(t.stats24h?.priceChange),
  liquidity: num(t.liquidity) || 0, volume24h: (num(t.stats24h?.buyVolume) || 0) + (num(t.stats24h?.sellVolume) || 0), mcap: num(t.mcap), holders: num(t.holderCount) || 0,
});
/** PreStocks' own tokens out of a search answer, deepest market first. Below $5k of liquidity a price means little, so those are left out. */
export function pickPreIpo(found: Raw[], minLiquidity = 5000): PreIpoToken[] {
  return found.filter((t) => t.isVerified === true && !!t.id && (t.tags || []).includes("prestocks") && !isLegacyPreIpo(t.symbol, t.id) && (num(t.liquidity) || 0) >= minLiquidity)
    .map((t) => row(t, String(t.name || t.symbol || "").replace(/\s*PreStocks\s*$/i, "").trim() || String(t.symbol)))
    .sort((a, b) => b.liquidity - a.liquidity);
}
/** Collector Crypt's token (the currency of its card packs): verified, and the exact mint its makers publish. */
export const CARDS_MINT = "CARDSccUMFKoPRZxt5vt3ksUbxEFEcnZ3H2pd3dKxYjp";
export function pickCards(found: Raw[]): PreIpoToken | null {
  const t = found.find((x) => x.id === CARDS_MINT && x.isVerified === true);
  return t ? row(t, "Collector Crypt") : null;
}
