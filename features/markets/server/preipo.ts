/**
 * Pre-IPO tokens and the collectibles token, read from Jupiter's token data (the same keyless host our token
 * charts use). The list is rebuilt at most once a minute and the last good one is kept through an outage.
 */
import "server-only";
import { CARDS_MINT, pickCards, pickPreIpo, type PreIpoToken } from "@/features/markets/model/preipo";
import { rememberIcon } from "../../spot/server/tokens";

const API = "https://datapi.jup.ag/v1/assets/search?query=";
export interface PreIpoBook { preipo: PreIpoToken[]; cards: PreIpoToken | null; at: number }
let book: PreIpoBook | null = null, loading: Promise<PreIpoBook> | null = null;

async function search(query: string): Promise<Record<string, unknown>[]> {
  const r = await fetch(API + encodeURIComponent(query), { cache: "no-store", signal: AbortSignal.timeout(8000), headers: { accept: "application/json", "user-agent": "everytick/1.0 (+https://everytick.xyz)" } });
  if (!r.ok) throw new Error("token data " + r.status);
  const j = await r.json();
  return Array.isArray(j) ? j : [];
}
/** The client only ever sees our own icon path. */
const own = (t: PreIpoToken): PreIpoToken => { rememberIcon(t.mint, t.icon); return { ...t, icon: t.icon ? "/api/tokens/icon/" + t.mint : null }; };

export async function preIpoBook(): Promise<PreIpoBook> {
  if (book && Date.now() - book.at < 60_000) return book;
  if (loading) return book || loading;
  loading = (async () => {
    const [a, b] = await Promise.all([search("prestocks"), search(CARDS_MINT).catch(() => [])]);
    const preipo = pickPreIpo(a).map(own), cards = pickCards(b);
    if (!preipo.length && book) return book; // an empty answer is an outage, not a delisting
    book = { preipo, cards: cards ? own(cards) : book?.cards || null, at: Date.now() };
    return book;
  })().catch((e) => { if (book) return book; throw e; }).finally(() => { loading = null; });
  return book || loading;
}
