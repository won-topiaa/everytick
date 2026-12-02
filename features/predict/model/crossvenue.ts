/**
 * Pure deterministic cross-venue Polymarket <-> Kalshi matching, arbitrage spread detection,
 * and Solana tradable asset correlation mapping for the Prediction Market Pro Terminal.
 */
import type { Event, Market, Provider } from "./predict.ts";

export interface LinkedAssetQuote {
  symbol: string;
  spotSymbol: string;
  category: "Equities" | "Crypto" | "Commodities & FX" | "Yield";
  mint: string;
  priceUsd: number;
  maxLongLeverage: number;
  maxShortLeverage: number;
  supplyYield: number | null;
}

export interface CrossVenueMatch {
  provider: Provider;
  eventId: string;
  marketId: string;
  title: string;
  yes: number;
  no: number;
  spreadCents: number;
  /** Positive when bestYes + bestNo < $1.00 across the two venues (gross cross-venue arb edge in %). */
  arbEdgePct: number;
  cheaperYes: Provider | "tie";
  url?: string;
}

export interface DeskEvent extends Event {
  provider: Provider;
  counterpart: CrossVenueMatch | null;
  linkedSymbols: string[];
}

export interface MacroCatalyst {
  id: string;
  name: string;
  full: string;
  agency: string;
  nextUnix: number;
  spxMovePct: number | null;
  btcMovePct: number | null;
}

const STOPWORDS = new Set([
  "will", "the", "a", "an", "in", "on", "of", "to", "by", "be", "for", "at", "is", "are",
  "or", "and", "from", "with", "than", "this", "that", "before", "after", "end", "year",
  "2025", "2026", "2027", "market", "price", "above", "below", "over", "under", "next",
  "what", "who", "win", "does", "do", "hit", "reach", "more", "less", "most", "new",
]);

const ENTITY_SYNONYMS: Readonly<Record<string, string>> = {
  bitcoin: "btc",
  btc: "btc",
  solana: "sol",
  sol: "sol",
  ethereum: "eth",
  eth: "eth",
  nvidia: "nvda",
  nvda: "nvda",
  tesla: "tsla",
  tsla: "tsla",
  apple: "aapl",
  aapl: "aapl",
  google: "googl",
  alphabet: "googl",
  googl: "googl",
  fomc: "fed",
  powell: "fed",
  "federal": "fed",
  rates: "rate",
  cuts: "cut",
  cutting: "cut",
  hikes: "hike",
  inflation: "cpi",
  sp500: "spx",
  "s&p": "spx",
  nasdaq: "ndx",
  qqq: "ndx",
  microstrategy: "mstr",
  strategy: "mstr",
  robinhood: "hood",
  circle: "crcl",
};

export function normalizeTokens(text: string): Set<string> {
  const raw = text
    .toLowerCase()
    .replace(/s&p\s*500/g, "sp500")
    .replace(/[^a-z0-9$\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const out = new Set<string>();
  for (const w of raw) {
    if (w.length <= 1 || STOPWORDS.has(w)) continue;
    out.add(ENTITY_SYNONYMS[w] || w);
  }
  return out;
}

/** Jaccard similarity weighted with exact numeric/dollar token agreement (e.g. "$100k", "50bps"). */
export function titleSimilarity(a: string, b: string): number {
  const ta = normalizeTokens(a);
  const tb = normalizeTokens(b);
  if (ta.size < 2 || tb.size < 2) return 0;
  let shared = 0;
  for (const t of ta) {
    if (tb.has(t)) shared += 1;
  }
  if (shared < 2) return 0;
  const union = ta.size + tb.size - shared;
  return union > 0 ? shared / union : 0;
}

function leadQuote(ev: Event): Market | null {
  return ev.markets.find((m) => m.yes > 0 && m.yes < 1) ?? ev.markets[0] ?? null;
}

/**
 * Pairs overlapping Polymarket and Kalshi events and calculates exact cross-venue spread in cents
 * and gross synthetic arbitrage edge (`1 - min(yes_a + no_b, yes_b + no_a)`).
 */
export function matchCrossVenue(polyEvents: Event[], kalshiEvents: Event[]): {
  poly: DeskEvent[];
  kalshi: DeskEvent[];
} {
  const polyMatch = new Map<string, CrossVenueMatch>();
  const kalshiMatch = new Map<string, CrossVenueMatch>();

  const candidates: { score: number; p: Event; k: Event; pm: Market; km: Market }[] = [];
  for (const p of polyEvents) {
    const pm = leadQuote(p);
    if (!pm || !(pm.yes > 0 && pm.yes < 1)) continue;
    for (const k of kalshiEvents) {
      const km = leadQuote(k);
      if (!km || !(km.yes > 0 && km.yes < 1)) continue;
      const score = titleSimilarity(p.title, k.title);
      if (score >= 0.42) {
        candidates.push({ score, p, k, pm, km });
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);

  const usedP = new Set<string>();
  const usedK = new Set<string>();
  for (const { p, k, pm, km } of candidates) {
    if (usedP.has(p.id) || usedK.has(k.id)) continue;
    usedP.add(p.id);
    usedK.add(k.id);

    const spreadCents = Math.round(Math.abs(pm.yes - km.yes) * 100);
    const pair1 = pm.yes + km.no;
    const pair2 = km.yes + pm.no;
    const bestCost = Math.min(pair1, pair2);
    const arbEdgePct = bestCost > 0 && bestCost < 0.995 ? +((1 - bestCost) * 100).toFixed(2) : 0;
    const cheaperYes: Provider | "tie" =
      Math.abs(pm.yes - km.yes) < 0.005 ? "tie" : pm.yes < km.yes ? "polymarket" : "kalshi";

    polyMatch.set(p.id, {
      provider: "kalshi",
      eventId: k.id,
      marketId: km.id,
      title: k.title,
      yes: km.yes,
      no: km.no,
      spreadCents,
      arbEdgePct,
      cheaperYes,
      url: k.url,
    });
    kalshiMatch.set(k.id, {
      provider: "polymarket",
      eventId: p.id,
      marketId: pm.id,
      title: p.title,
      yes: pm.yes,
      no: pm.no,
      spreadCents,
      arbEdgePct,
      cheaperYes,
      url: p.url,
    });
  }

  return {
    poly: polyEvents.map((ev) => ({
      ...ev,
      provider: "polymarket" as const,
      counterpart: polyMatch.get(ev.id) ?? null,
      linkedSymbols: matchLinkedSolanaAssets(ev.title, ev.category),
    })),
    kalshi: kalshiEvents.map((ev) => ({
      ...ev,
      provider: "kalshi" as const,
      counterpart: kalshiMatch.get(ev.id) ?? null,
      linkedSymbols: matchLinkedSolanaAssets(ev.title, ev.category),
    })),
  };
}

const ASSET_RULES: { re: RegExp; syms: string[] }[] = [
  { re: /\b(nvidia|nvda|gpu|chip|semiconductor|blackwell|openai|anthropic|ai model|chatgpt|claude)\b/i, syms: ["NVDA", "QQQ", "SOL"] },
  { re: /\b(tesla|tsla|robotaxi|cybertruck|elon|musk|spacex)\b/i, syms: ["TSLA", "QQQ", "BTC"] },
  { re: /\b(apple|aapl|iphone|tim cook)\b/i, syms: ["AAPL", "QQQ"] },
  { re: /\b(google|googl|alphabet|gemini|youtube|waymo)\b/i, syms: ["GOOGL", "QQQ"] },
  { re: /\b(microstrategy|mstr|saylor)\b/i, syms: ["MSTR", "BTC"] },
  { re: /\b(robinhood|hood|circle|usdc|crcl|coinbase)\b/i, syms: ["HOOD", "CRCL", "SOL"] },
  { re: /\b(solana|sol\b|pump\.fun|jupiter|jup\b|jlp|memecoin)\b/i, syms: ["SOL", "JLP", "JITOSOL"] },
  { re: /\b(bitcoin|btc|etf|crypto|ethereum|eth\b|sec\b)\b/i, syms: ["BTC", "SOL", "MSTR"] },
  { re: /\b(fed|fomc|powell|rate cut|rate hike|interest rate|cpi|inflation|recession|gdp|payroll|jobs|unemployment|tariff|treasury|yield|s&p|sp500|nasdaq|spy|qqq|stock market)\b/i, syms: ["SPY", "QQQ", "BTC", "SOL"] },
  { re: /\b(gold|oil|commodity|dollar|usd|fx|eur|gbp|pound|euro)\b/i, syms: ["GBPUSD", "SPY", "BTC"] },
];

/** Maps any real-world prediction event to its highest-correlation Solana tokenized stocks & crypto. */
export function matchLinkedSolanaAssets(title: string, category: string): string[] {
  const syms: string[] = [];
  const hay = `${title} ${category}`;
  for (const r of ASSET_RULES) {
    if (r.re.test(hay)) {
      for (const s of r.syms) {
        if (!syms.includes(s)) syms.push(s);
      }
    }
  }
  if (syms.length === 0) {
    const cat = category.toLowerCase();
    if (cat.includes("econ") || cat.includes("fin") || cat.includes("polit")) return ["SPY", "QQQ", "BTC"];
    if (cat.includes("tech")) return ["NVDA", "QQQ", "AAPL"];
    if (cat.includes("crypto")) return ["SOL", "BTC", "JLP"];
    return ["SOL", "SPY"];
  }
  return syms.slice(0, 4);
}
