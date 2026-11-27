import "server-only";
import { egressFetch } from "@/lib/server/egress";
import { shapeEvent, type Event, type Market, type Provider, type RawEvent } from "../model/predict";

const CACHE_MS = 20_000;
const cache = new Map<string, { at: number; events: Event[]; source: "jupiter" | "direct" }>();
const inflight = new Map<string, Promise<{ events: Event[]; source: "jupiter" | "direct" }>>();

const POLY_TAG_MAP: Record<string, string> = {
  crypto: "crypto",
  sports: "sports",
  politics: "politics",
  economics: "economics",
  finance: "finance",
  tech: "tech",
  culture: "pop-culture",
};

const KALSHI_CAT_MAP: Record<string, string[]> = {
  crypto: ["crypto"],
  sports: ["sports"],
  politics: ["politics", "elections"],
  economics: ["economics"],
  finance: ["financials", "finance"],
  tech: ["science and technology", "tech"],
  culture: ["entertainment", "culture"],
};

const num = (v: unknown) => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : 0;
};

const safeImg = (u: unknown) => (typeof u === "string" && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : null);
const trimText = (u: unknown, max = 1400): string | undefined => {
  if (typeof u !== "string") return undefined;
  const s = u.trim();
  if (!s) return undefined;
  return s.length > max ? s.slice(0, max).trimEnd() + "…" : s;
};
const dedupRules = (raw: unknown, evDesc: string | undefined): string | undefined => {
  const r = trimText(raw, 900);
  if (!r) return undefined;
  if (evDesc && (r === evDesc || evDesc.startsWith(r.slice(0, 120)))) return undefined;
  return r;
};

function parseJsonArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === "string" && v.trim().startsWith("[")) {
    try {
      const a = JSON.parse(v);
      return Array.isArray(a) ? a.map(String) : [];
    } catch { return []; }
  }
  return [];
}

async function fetchJupiterEvents(provider: Provider, category: string): Promise<Event[] | null> {
  const key = process.env.JUP_API_KEY?.trim();
  if (!key) return null;
  const q = new URLSearchParams({ provider, includeMarkets: "true", limit: "36" });
  if (category === "trending") q.set("filter", "trending");
  else { q.set("category", category); q.set("sortBy", "volume24hr"); q.set("sortDirection", "desc"); }
  const r = await egressFetch("https://api.jup.ag/prediction/v1/events?" + q.toString(), {
    lane: "trade",
    timeoutMs: 6000,
    headers: { accept: "application/json", "x-api-key": key },
  }).catch(() => null);
  if (!r?.ok) return null;
  const j = (await r.json().catch(() => null)) as { data?: RawEvent[] } | null;
  if (!Array.isArray(j?.data)) return null;
  const out = j.data.map(shapeEvent).filter((e): e is Event => !!e);
  return out.length ? out : null;
}

async function fetchPolymarketDirect(category: string): Promise<Event[]> {
  const q = new URLSearchParams({
    active: "true",
    closed: "false",
    order: "volume24hr",
    ascending: "false",
    limit: "40",
  });
  if (category !== "trending" && POLY_TAG_MAP[category]) q.set("tag_slug", POLY_TAG_MAP[category]);
  const r = await egressFetch("https://gamma-api.polymarket.com/events?" + q.toString(), {
    lane: "trade",
    timeoutMs: 8000,
    headers: { accept: "application/json" },
  }).catch(() => null);
  if (!r?.ok) return [];
  const list = (await r.json().catch(() => null)) as Record<string, unknown>[] | null;
  if (!Array.isArray(list)) return [];

  const events: Event[] = [];
  for (const ev of list) {
    const evDesc = trimText(ev.description, 1400);
    const rawMarkets = Array.isArray(ev.markets) ? (ev.markets as Record<string, unknown>[]) : [];
    const markets: Market[] = [];
    for (const m of rawMarkets) {
      if (m.closed === true || m.active === false) continue;
      const prices = parseJsonArray(m.outcomePrices).map(Number);
      const clobIds = parseJsonArray(m.clobTokenIds);
      const outcomes = parseJsonArray(m.outcomes);
      const bestAsk = num(m.bestAsk);
      const bestBid = num(m.bestBid);
      const pYes = prices[0] > 0 && prices[0] < 1 ? prices[0] : (bestAsk > 0 && bestAsk < 1 ? bestAsk : 0);
      const pNo = prices[1] > 0 && prices[1] < 1 ? prices[1] : (pYes > 0 && pYes < 1 ? Math.max(0.01, Math.min(0.99, 1 - pYes)) : 0);
      if (!(pYes > 0 || pNo > 0)) continue;
      const sellYes = bestBid > 0 && bestBid < 1 ? bestBid : Math.max(0.01, pYes - 0.01);
      const sellNo = bestAsk > 0 && bestAsk < 1 ? Math.max(0.01, 1 - bestAsk) : Math.max(0.01, pNo - 0.01);
      const closeMs = typeof m.endDate === "string" ? Date.parse(m.endDate) : NaN;
      const token = clobIds[0] && /^\d{6,90}$/.test(clobIds[0]) ? clobIds[0] : null;
      const jupId = m.id ? "POLY-" + String(m.id) : String(m.conditionId || "");
      markets.push({
        id: jupId,
        title: String(m.groupItemTitle || m.question || ev.title || ""),
        open: true,
        yes: pYes,
        no: pNo,
        sellYes,
        sellNo,
        volume: num(m.volumeNum ?? m.volume),
        liquidity: num(m.liquidityNum ?? m.liquidity),
        rules: dedupRules(m.description, evDesc),
        outcomes: outcomes.length === 2 ? outcomes : undefined,
        tokenId: token || undefined,
        closes: Number.isFinite(closeMs) ? closeMs : null,
        team: null,
        history: token ? { provider: "polymarket", token } : null,
      });
    }
    if (!markets.length) continue;
    markets.sort((a, b) => b.yes - a.yes);
    const topMarkets = markets.slice(0, 24);
    const closeMs = typeof ev.endDate === "string" ? Date.parse(ev.endDate) : NaN;
    const slug = typeof ev.slug === "string" ? ev.slug : "";
    events.push({
      id: "POLY-" + String(ev.id || slug),
      title: String(ev.title || ""),
      subtitle: typeof ev.subtitle === "string" ? ev.subtitle : undefined,
      description: evDesc,
      live: !!ev.live,
      category: category === "trending" ? String((ev.tags as { label?: string }[] | undefined)?.[0]?.label || "Trending") : category,
      league: "",
      logo: safeImg(ev.image || ev.icon),
      volume: num(ev.volume),
      volume24h: num(ev.volume24hr),
      liquidity: num(ev.liquidity),
      closes: Number.isFinite(closeMs) ? closeMs : null,
      starts: null,
      game: false,
      url: slug ? "https://polymarket.com/event/" + encodeURIComponent(slug) : undefined,
      markets: topMarkets,
    });
  }
  // Rank competitive, actively priced events ahead of near-resolved 99.5%+ markets
  const competitive = (ev: Event) => ev.markets.some((m) => m.yes >= 0.03 && m.yes <= 0.97);
  events.sort((a, b) => Number(competitive(b)) - Number(competitive(a)) || (b.volume24h || b.volume) - (a.volume24h || a.volume));
  return events;
}

async function fetchKalshiDirect(category: string): Promise<Event[]> {
  const q = new URLSearchParams({ with_nested_markets: "true", status: "open", limit: "60" });
  const r = await egressFetch("https://api.elections.kalshi.com/trade-api/v2/events?" + q.toString(), {
    lane: "trade",
    timeoutMs: 8000,
    headers: { accept: "application/json" },
  }).catch(() => null);
  if (!r?.ok) return [];
  const j = (await r.json().catch(() => null)) as { events?: Record<string, unknown>[] } | null;
  if (!Array.isArray(j?.events)) return [];

  const allowCats = category !== "trending" ? KALSHI_CAT_MAP[category] : null;
  const events: Event[] = [];
  for (const ev of j.events) {
    const cat = String(ev.category || "");
    if (allowCats && !allowCats.some((c) => cat.toLowerCase().includes(c))) continue;
    const series = String(ev.series_ticker || "");
    const rawMarkets = Array.isArray(ev.markets) ? (ev.markets as Record<string, unknown>[]) : [];
    const markets: Market[] = [];
    let evVol = 0, evVol24 = 0, evLiq = 0;
    for (const m of rawMarkets) {
      if (m.status && m.status !== "active" && m.status !== "open") continue;
      const yesAsk = num(m.yes_ask_dollars) || num(m.yes_ask) / 100 || num(m.last_price_dollars) || num(m.last_price) / 100;
      const yesBid = num(m.yes_bid_dollars) || num(m.yes_bid) / 100;
      const noAsk = num(m.no_ask_dollars) || num(m.no_ask) / 100 || (yesBid > 0 && yesBid < 1 ? 1 - yesBid : yesAsk > 0 && yesAsk < 1 ? 1 - yesAsk : 0);
      const noBid = num(m.no_bid_dollars) || num(m.no_bid) / 100 || (yesAsk > 0 && yesAsk < 1 ? 1 - yesAsk : 0);
      if (!(yesAsk > 0 && yesAsk < 1) && !(noAsk > 0 && noAsk < 1)) continue;
      const ticker = String(m.ticker || "");
      const vol = num(m.volume);
      const vol24 = num(m.volume_24h);
      const liq = num(m.liquidity_dollars) || num(m.liquidity) / 100;
      evVol += vol; evVol24 += vol24; evLiq += liq;
      const closeMs = typeof m.close_time === "string" ? Date.parse(m.close_time) : NaN;
      markets.push({
        id: ticker,
        title: String(m.yes_sub_title || m.subtitle || m.title || ev.title || ticker),
        open: true,
        yes: yesAsk > 0 && yesAsk < 1 ? yesAsk : Math.max(0.01, 1 - noAsk),
        no: noAsk > 0 && noAsk < 1 ? noAsk : Math.max(0.01, 1 - yesAsk),
        sellYes: yesBid > 0 && yesBid < 1 ? yesBid : Math.max(0.01, yesAsk - 0.01),
        sellNo: noBid > 0 && noBid < 1 ? noBid : Math.max(0.01, noAsk - 0.01),
        volume: vol,
        liquidity: liq,
        rules: trimText([m.rules_primary, m.rules_secondary].filter(Boolean).map(String).join("\n"), 1200),
        ticker,
        series: series || undefined,
        closes: Number.isFinite(closeMs) ? closeMs : null,
        team: null,
        history: series && ticker ? { provider: "kalshi", series, ticker } : null,
      });
    }
    if (!markets.length) continue;
    markets.sort((a, b) => b.yes - a.yes);
    const topMarkets = markets.slice(0, 24);
    const evDesc = topMarkets[0]?.rules;
    for (const m of topMarkets) {
      if (evDesc && m.rules === evDesc) m.rules = undefined;
    }
    const ticker = String(ev.event_ticker || "");
    events.push({
      id: ticker,
      title: String(ev.title || ticker),
      subtitle: typeof ev.sub_title === "string" ? ev.sub_title : undefined,
      description: evDesc,
      live: false,
      category: cat || category,
      league: "",
      logo: null,
      volume: evVol,
      volume24h: evVol24,
      liquidity: evLiq,
      closes: markets[0]?.closes ?? null,
      starts: null,
      game: false,
      url: series ? "https://kalshi.com/markets/" + encodeURIComponent(series.toLowerCase()) : undefined,
      markets: topMarkets,
    });
  }
  const competitive = (ev: Event) => ev.markets.some((m) => m.yes >= 0.03 && m.yes <= 0.97);
  events.sort((a, b) => Number(competitive(b)) - Number(competitive(a)) || (b.volume24h || b.volume) - (a.volume24h || a.volume));
  return events.slice(0, 36);
}

export async function getPredictEvents(provider: Provider, category: string): Promise<{ events: Event[]; source: "jupiter" | "direct"; jupiterReady: boolean }> {
  const key = provider + ":" + category;
  const hit = cache.get(key);
  const jupiterReady = Boolean(process.env.JUP_API_KEY?.trim());
  if (hit && Date.now() - hit.at < CACHE_MS) return { events: hit.events, source: hit.source, jupiterReady };
  let p = inflight.get(key);
  if (!p) {
    p = (async () => {
      const [jup, direct] = await Promise.all([
        fetchJupiterEvents(provider, category),
        provider === "polymarket" ? fetchPolymarketDirect(category) : fetchKalshiDirect(category),
      ]);
      if (jup && jup.length) {
        // Enrich Jupiter events with rules/liquidity/url from direct feed when titles match
        const byTitle = new Map(direct.map((e) => [e.title.toLowerCase(), e]));
        const merged = jup.map((ev) => {
          const d = byTitle.get(ev.title.toLowerCase());
          if (!d) return ev;
          return {
            ...ev,
            subtitle: ev.subtitle || d.subtitle,
            description: ev.description || d.description,
            liquidity: ev.liquidity || d.liquidity,
            url: ev.url || d.url,
          };
        });
        cache.set(key, { at: Date.now(), events: merged, source: "jupiter" });
        return { events: merged, source: "jupiter" as const };
      }
      if (direct.length) cache.set(key, { at: Date.now(), events: direct, source: "direct" });
      return { events: direct, source: "direct" as const };
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  const res = await p;
  return { ...res, jupiterReady };
}
