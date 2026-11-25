/**
 * What a group of a board is on. In this terminal a token is a market like any other: a group (A to D) holds a
 * perp market by its symbol ("SOL") or a Solana token by its mint ("tk:" + mint), and the blocks that follow the
 * group show whichever it is: the chart of it, the ticket for it (an order for a perp, a swap for a token), its
 * read. Before 2026-11-14 a token was another page of the old site.
 */
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const TK = "tk:";

export function isToken(id: unknown): id is string {
  return typeof id === "string" && id.startsWith(TK) && MINT.test(id.slice(TK.length));
}
/** the mint of a token id; null for a perp symbol or anything malformed */
export function mintOf(id: unknown): string | null {
  return isToken(id) ? id.slice(TK.length) : null;
}
export const tokenId = (mint: string) => TK + mint;

/** A mint named in the address (/os?token=…): a well-formed mint and nothing else, or null. */
export function mintIn(raw: string | null | undefined): string | null {
  const s = (raw || "").trim();
  return MINT.test(s) ? s : null;
}

/** How a market is written where there is room for a word: the perp's symbol, the token's ticker, or a short mint until the ticker is known. */
export function labelOf(id: string, tickers: Record<string, string | undefined> = {}): string {
  const mint = mintOf(id);
  if (!mint) return id;
  return tickers[mint] || mint.slice(0, 4) + "…" + mint.slice(-4);
}

/** The perp symbol a perp-only thing (the agent's focus, a habit count) may use: the id itself, or null for a token. */
export const perpOf = (id: string | null | undefined): string | null => (id && !id.startsWith(TK) ? id : null);
