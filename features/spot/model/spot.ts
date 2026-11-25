/**
 * A token traded spot as a terminal tab. The tab is keyed by the token's mint address, which is case-sensitive:
 * nothing here ever changes its case, and anything that is not a mint is refused before it can become a tab.
 */
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isMint = (v: unknown): v is string => typeof v === "string" && MINT.test(v);
/** The tab's id. Unlike market tabs it keeps the address exactly as written. */
export const spotTabId = (mint: string) => "spot-" + mint;
/** What the tab shows before the token's name is known (or when it has none): the ends of its address. */
export const shortMint = (mint: string) => (mint.length > 9 ? mint.slice(0, 4) + "…" + mint.slice(-4) : mint);
/** The tab's label: the token's symbol when there is a usable one, the short address otherwise. */
export function spotLabel(title: string | null | undefined, mint: string): string {
  const t = (title || "").trim();
  return t && t !== "?" ? (t.length > 12 ? t.slice(0, 11) + "…" : t) : shortMint(mint);
}
/** Decimals to show a price with: enough to see it move, never a wall of digits. */
export const priceDp = (v: number) => (v >= 1000 ? 1 : v >= 10 ? 2 : v >= 0.1 ? 4 : v >= 0.001 ? 6 : 9);
