/**
 * What the "new tab" box offers for what was typed: one search across everything a tab can hold — our perp
 * markets, any Solana token (as a spot tab), lending and vault markets (the Earn tab), and the terminal's views.
 *
 * Results come in groups in a fixed order (perps, tokens, lending, views — a view named in full moves up), a few rows each, so a perp never sinks under a wall of same-named
 * tokens and the list keeps its shape while results arrive. Inside a group: an exact ticker first, then a ticker
 * that starts with what was typed, then anything containing it; ties go to the more traded. A token Jupiter has
 * verified ranks above unverified ones of the same match, and an unverified token whose ticker equals a verified
 * token's or one of our markets' is marked a copy — its name is whatever its creator typed.
 */
export interface SearchPerp { symbol: string; name?: string | null; volume?: number | null }
export interface SearchToken { mint: string; symbol: string; name: string; verified: boolean; liquidity: number | null; vol24h: number | null }
export interface SearchEarn { id: string; kind: "reserve" | "vault"; symbol: string; name?: string | null; supplyApy: number | null; suppliedUsd: number | null }
export interface SearchView { id: string; title: string; words: string }

export type Hit =
  | { kind: "perp"; key: string; symbol: string; name: string }
  | { kind: "token"; key: string; mint: string; symbol: string; name: string; verified: boolean; copy: boolean }
  | { kind: "mint"; key: string; mint: string }
  | { kind: "earn"; key: string; id: string; symbol: string; what: "reserve" | "vault"; apy: number | null }
  | { kind: "view"; key: string; id: string; title: string };
export interface Group { title: string; hits: Hit[] }

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const PER_GROUP = 5;

/** 3 exact ticker · 2 ticker starts with it · 1 ticker or name contains it · 0 no match */
function match(q: string, ticker: string, name = ""): number {
  const t = ticker.toLowerCase(), n = name.toLowerCase();
  if (t === q) return 3;
  if (t.startsWith(q)) return 2;
  return t.includes(q) || n.includes(q) ? 1 : 0;
}
const num = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export function tabSearch(query: string, src: { perps: SearchPerp[]; tokens: SearchToken[]; earn: SearchEarn[]; views: SearchView[] }): Group[] {
  const raw = query.trim();
  const q = raw.toLowerCase();
  if (!q) return [];
  const out: Group[] = [];

  const perps = src.perps.map((m) => ({ m, s: match(q, m.symbol, m.name || "") })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || num(b.m.volume) - num(a.m.volume)).slice(0, PER_GROUP);
  if (perps.length) out.push({ title: "Perps", hits: perps.map(({ m }) => ({ kind: "perp", key: "perp:" + m.symbol, symbol: m.symbol, name: m.name || m.symbol })) });

  // an address typed or pasted in full is that token, whatever the search knows about it
  const tokenHits: Hit[] = [];
  if (MINT.test(raw) && !src.tokens.some((t) => t.mint === raw)) tokenHits.push({ kind: "mint", key: "mint:" + raw, mint: raw });
  const taken = new Set<string>([...src.perps.map((m) => m.symbol.toLowerCase()), ...src.tokens.filter((t) => t.verified).map((t) => t.symbol.toLowerCase())]);
  const seen = new Set<string>();
  const tokens = src.tokens.filter((t) => t && MINT.test(t.mint) && !seen.has(t.mint) && !!seen.add(t.mint))
    .map((t) => ({ t, s: t.mint === raw ? 4 : match(q, t.symbol, t.name) })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || Number(b.t.verified) - Number(a.t.verified) || num(b.t.vol24h) + num(b.t.liquidity) - num(a.t.vol24h) - num(a.t.liquidity))
    .slice(0, PER_GROUP - tokenHits.length);
  for (const { t } of tokens) tokenHits.push({ kind: "token", key: "token:" + t.mint, mint: t.mint, symbol: t.symbol, name: t.name, verified: t.verified, copy: !t.verified && taken.has(t.symbol.toLowerCase()) });
  if (tokenHits.length) out.push({ title: "Tokens", hits: tokenHits });

  const earn = src.earn.map((e) => ({ e, s: match(q, e.symbol, e.name || "") })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || num(b.e.suppliedUsd) - num(a.e.suppliedUsd)).slice(0, 3);
  if (earn.length) out.push({ title: "Earn", hits: earn.map(({ e }) => ({ kind: "earn", key: "earn:" + e.id, id: e.id, symbol: e.symbol, what: e.kind, apy: e.supplyApy })) });

  // A view is found by a word of its title or of what it is for that starts with what was typed ("lend" finds
  // Earn, and does not find Releases through "calendar"). When what was typed is one of those words in full, the
  // person named the view: it goes straight after the perps, ahead of tokens that merely carry the word.
  const wordsOf = (v: SearchView) => (v.title + " " + v.words).toLowerCase().split(/\s+/);
  const views = src.views.map((v) => ({ v, s: v.title.toLowerCase() === q || wordsOf(v).includes(q) ? 2 : wordsOf(v).some((w) => w.startsWith(q)) || v.title.toLowerCase().startsWith(q) ? 1 : 0 }))
    .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, PER_GROUP);
  if (views.length) {
    const group: Group = { title: "Views", hits: views.map(({ v }) => ({ kind: "view", key: "view:" + v.id, id: v.id, title: v.title })) };
    if (views[0].s === 2) out.splice(out[0]?.title === "Perps" ? 1 : 0, 0, group); else out.push(group);
  }
  return out;
}

/** The groups as one list, for moving through with the arrow keys. */
export const flatHits = (groups: Group[]): Hit[] => groups.flatMap((g) => g.hits);

/**
 * The market the new-tab page offers to open ("Open SOL as: Trade, Options, Lens"). It starts from whatever the
 * tab in front is about — but only a listed market can be opened as one. A workspace tab is "about" its own id
 * and a token tab about a mint, and those were printed as if they were tickers ("Open ws-nqd1bog as …").
 * Then it is SOL, or the first market there is.
 */
export function marketToOffer(focus: string | null | undefined, symbols: string[]): string {
  if (focus && symbols.includes(focus)) return focus;
  return symbols.includes("SOL") ? "SOL" : symbols[0] || "SOL";
}
