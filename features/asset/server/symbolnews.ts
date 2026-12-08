import { attachImages, headlines, matchNews, symbolFeed } from "@/features/asset/server/news";
import { ensureLiveMarkets } from "../../perps/server/marketlist";
import { aboutSubject } from "@/features/asset/model/newsfilter";
import { shared } from "@/lib/server/shared";

/** Per symbol: serve what we have at once, refresh in the background after 60 s. */
const memo = shared("symbolNews", () => new Map<string, { at: number; body: { symbol: string; items: unknown[] }; pending: Promise<unknown> | null }>());

/**
 * `hint` is what the asker knows that we cannot work out from the word alone: that it is a token (not a company),
 * and its ticker when the word is its name. A market of ours answers both by itself.
 */
export interface NewsHint { token?: boolean; ticker?: string }
export async function symbolNews(symbol: string, hint: NewsHint = {}): Promise<{ symbol: string; items: unknown[] }> {
  const key = symbol.toUpperCase() + (hint.token ? "|t|" + (hint.ticker || "").toUpperCase() : "");
  const hit = memo.get(key);
  if (hit) {
    // three minutes: each refresh is a search at three news services, and a subject's news does not turn over faster
    if (Date.now() - hit.at > 180_000 && !hit.pending) {
      hit.pending = build(symbol, hint).then((body) => { if (body.items.length || !hit.body.items.length) memo.set(key, { at: Date.now(), body, pending: null }); else hit.pending = null; }).catch(() => { hit.pending = null; })
    }
    return hit.body;
  }
  const body = await build(symbol, hint);
  memo.set(key, { at: Date.now(), body, pending: null });
  if (memo.size > 300) memo.delete(memo.keys().next().value as string);
  return body;
}

async function build(symbol: string, hint: NewsHint): Promise<{ symbol: string; items: unknown[] }> {
  try {
    const market = (await ensureLiveMarkets()).find((m) => m.symbol.toLowerCase() === symbol.toLowerCase());
    const name = market?.name || symbol;
    // a crypto market of ours, or a token the asker vouched for: its name may be an everyday word (features/asset/model/newsfilter.ts)
    const token = market ? market.category === "Crypto" : !!hint.token;
    const ticker = market?.symbol || (hint.ticker || "").trim() || symbol;
    const subject = { symbol: ticker, name, token };
    const [licensed, shared, focused] = await Promise.all([licensedFeed(symbol), headlines(), symbol ? symbolFeed(ticker, name, token) : Promise.resolve([])]);
    const matched = symbol ? matchNews(shared, market?.symbol || symbol, name) : [];
    const merged = dedupe([
      ...licensed,
      // a token's headlines must each be about the token; a company's are found by its name as before
      ...(token ? [...matched, ...focused].filter((h) => aboutSubject(h.title, h.source, subject)) : [...matched, ...focused]),
    // newest first: putting stories with a picture first let day-old crypto headlines with pictures push a share's
    // own news (Yahoo's and Bing's come without one) off the list; pictures are looked up afterwards for the twelve kept
    ]).sort((a, b) => b.time - a.time);
    const items = await attachImages(merged.slice(0, 12));
    return { symbol: market?.symbol || symbol, items };
  } catch {
    return { symbol, items: [] };
  }
}

function dedupe<T extends { url: string; title: string; time: number }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = item.url || item.title;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => b.time - a.time);
}

async function licensedFeed(symbol: string) {
  const url = process.env.EVERYTICK_NEWS_API_URL;
  const key = process.env.EVERYTICK_NEWS_API_KEY;
  if (!url || !key || !symbol) return [];
  try {
    const endpoint = new URL(url);
    endpoint.searchParams.set("symbol", symbol);
    const r = await fetch(endpoint, { signal: AbortSignal.timeout(5000), headers: { authorization: "Bearer " + key, "user-agent": "everytick/1.0" } });
    if (!r.ok) return [];
    const body = await r.json() as { articles?: Record<string, unknown>[] };
    return (body.articles || []).map((row) => ({
      title: String(row.title || ""),
      source: String(row.source || "News"),
      time: Date.parse(String(row.published_at || "")) || Date.now(),
      url: String(row.url || ""),
      image: typeof row.image_url === "string" ? row.image_url : null,
      symbols: [symbol],
    })).filter((item) => item.title && item.url);
  } catch {
    return [];
  }
}
