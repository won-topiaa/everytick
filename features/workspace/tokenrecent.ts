/**
 * The tokens a trader picked in a block, most recent first, kept on this device. A block that needs a token offers
 * them before anything is typed, with a few names everybody knows, so most picks are one press.
 */
export interface PickedToken { mint: string; symbol: string; name?: string; icon?: string | null }

export const RECENT_MAX = 6;
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Names to start from when nothing was picked yet (checked against our own token API, 2026-11-14). */
export const KNOWN: PickedToken[] = [
  { mint: "So11111111111111111111111111111111111111112", symbol: "SOL" },
  { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP" },
  { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK" },
  { mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", symbol: "WIF" },
  { mint: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", symbol: "JTO" },
  { mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", symbol: "PYTH" },
];

/** What was stored, made safe to use: only well-formed entries, one per token, no more than the list holds. */
export function readRecent(raw: string | null | undefined, max = RECENT_MAX): PickedToken[] {
  let list: unknown;
  try { list = JSON.parse(raw || "[]"); } catch { return []; }
  if (!Array.isArray(list)) return [];
  const out: PickedToken[] = [], seen = new Set<string>();
  for (const x of list) {
    if (!x || typeof x !== "object") continue;
    const t = x as Record<string, unknown>;
    if (typeof t.mint !== "string" || !MINT.test(t.mint) || typeof t.symbol !== "string" || !t.symbol || seen.has(t.mint)) continue;
    seen.add(t.mint);
    out.push({ mint: t.mint, symbol: t.symbol.slice(0, 24), ...(typeof t.name === "string" ? { name: t.name.slice(0, 60) } : {}), ...(typeof t.icon === "string" ? { icon: t.icon.slice(0, 400) } : {}) });
    if (out.length >= max) break;
  }
  return out;
}

/** The list after a pick: that token first, once. */
export function pushRecent(list: PickedToken[], t: PickedToken, max = RECENT_MAX): PickedToken[] {
  if (!MINT.test(t.mint) || !t.symbol) return list;
  return [t, ...list.filter((x) => x.mint !== t.mint)].slice(0, max);
}

/** What to offer before anything is typed: the trader's own picks, then known names they have not picked. */
export function offers(recent: PickedToken[], known = KNOWN, max = RECENT_MAX): { recent: PickedToken[]; known: PickedToken[] } {
  const mine = recent.slice(0, max);
  const has = new Set(mine.map((t) => t.mint));
  return { recent: mine, known: known.filter((t) => !has.has(t.mint)).slice(0, Math.max(0, max - mine.length)) };
}
