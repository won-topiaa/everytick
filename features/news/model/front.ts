/**
 * The news front: many publishers' headlines arranged the way an edited front page is (studied on decrypt.co,
 * 18 Nov 2026: one lead with a large picture, a short list of top stories, then sections by subject, each story
 * with its picture, publisher and age). We publish nothing ourselves, so the editing is by rule:
 *  - one story a row: the same story told by several publishers is one entry, and how many told it is its weight;
 *  - the lead is the heaviest story of the last six hours that has a picture; top stories follow by weight, then age;
 *  - a section is a subject, decided by words in the title;
 *  - a story names the markets it is about, so a reader can open them.
 * Pure. Only titles, publishers, times and links are used: the stories are read where they were published.
 */
export interface FrontItem { title: string; source: string; time: number; url: string; image: string | null }
export interface FrontStory extends FrontItem { topic: Topic; also: string[]; markets: string[]; /** a large picture, where the story leads */ wide?: string | null }
export const TOPICS = ["Markets", "Bitcoin", "Ethereum", "Solana", "DeFi", "Stocks", "Policy", "AI", "More"] as const;
export type Topic = (typeof TOPICS)[number];

const RULES: [Topic, RegExp][] = [
  ["Policy", /\b(SEC|CFTC|regulat\w*|lawmakers?|senate|congress|bill|court|judge|lawsuit|sues?|pleads?|guilty|sanction\w*|ban(s|ned)?|treasury|white house|fed(eral reserve)?|tax(es)?|MiCA)\b/i],
  ["AI", /\b(AI|artificial intelligence|OpenAI|Anthropic|GPT|LLM|agents?|Nvidia|chips?|data cent(er|re)s?)\b/],
  ["Solana", /\b(Solana|SOL|Jupiter|Raydium|Pump\.?fun|Phantom|Jito|Helius|Kamino|Drift)\b/],
  ["Bitcoin", /\b(Bitcoin|BTC|Strategy|MicroStrategy|miners?|mining|halving|Satoshi)\b/],
  ["Ethereum", /\b(Ethereum|ETH|Ether|Vitalik|EIP-?\d+|layer[- ]?2|L2|Base|Arbitrum|Optimism)\b/],
  ["DeFi", /\b(DeFi|DEX|lending|yield|stablecoins?|USDC|USDT|Tether|Circle|Aave|Uniswap|Hyperliquid|perps?|liquidat\w*|hack(ed|s)?|exploit\w*|bridge)\b/i],
  ["Stocks", /\b(stocks?|shares|earnings|Nasdaq|S&P|Dow|IPO|Wall Street|Tesla|Apple|Microsoft|Amazon|Meta|Alphabet|Coinbase|Robinhood|bonds?|yields?|tokenized)\b/i],
  ["Markets", /\b(price|rall(y|ies)|surges?|slides?|drops?|falls?|jumps?|plunges?|record|all-time high|ETF|flows?|traders?|market|bull|bear|selloff|sell-off)\b/i],
];
export function topicOf(title: string): Topic {
  for (const [t, re] of RULES) if (re.test(title)) return t;
  return "More";
}

const STOP = new Set(["the", "a", "an", "to", "of", "in", "on", "for", "and", "as", "at", "is", "its", "with", "after", "by", "from", "that", "this", "says", "amid", "over", "into", "new", "how", "why", "what", "will", "are", "be", "has", "it", "us"]);
const words = (title: string) => new Set(title.toLowerCase().replace(/[^a-z0-9$% ]+/g, " ").split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)));
/** two titles tell one story when most of the shorter one's words are in the other (measured: 0.6 keeps rewrites, drops neighbours) */
export function sameStory(a: string, b: string): boolean {
  const x = words(a), y = words(b);
  const small = x.size <= y.size ? x : y, big = small === x ? y : x;
  if (small.size < 4) return false;
  let hit = 0;
  for (const w of small) if (big.has(w)) hit++;
  return hit / small.size >= 0.6;
}

/** markets a title is about: a ticker as a word, or the market's name; `markets` is what we list */
export function marketsIn(title: string, markets: { symbol: string; name?: string | null }[]): string[] {
  const out: string[] = [];
  for (const m of markets) {
    const name = (m.name || "").trim();
    const bySymbol = m.symbol.length >= 3 && new RegExp("(^|[^A-Za-z0-9])\\$?" + m.symbol.replace(/[^A-Za-z0-9]/g, "") + "($|[^A-Za-z0-9])").test(title);
    const byName = name.length >= 4 && new RegExp("\\b" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(title);
    if (bySymbol || byName) out.push(m.symbol);
    if (out.length === 3) break;
  }
  return out;
}

export interface Front { lead: FrontStory | null; top: FrontStory[]; sections: { topic: Topic; stories: FrontStory[] }[]; publishers: string[]; newest: number }

export function buildFront(items: FrontItem[], markets: { symbol: string; name?: string | null }[], now: number): Front {
  const fresh = items.filter((i) => now - i.time < 36 * 3600_000 && i.time <= now + 600_000).sort((a, b) => b.time - a.time);
  const stories: FrontStory[] = [];
  for (const it of fresh) {
    const twin = stories.find((s) => Math.abs(s.time - it.time) < 18 * 3600_000 && sameStory(s.title, it.title));
    if (twin) { if (twin.source !== it.source && !twin.also.includes(it.source)) twin.also.push(it.source); if (!twin.image && it.image) twin.image = it.image; continue; }
    stories.push({ ...it, topic: topicOf(it.title), also: [], markets: marketsIn(it.title, markets) });
  }
  // weight: how many publishers told it; among equals the newer first
  const ranked = [...stories].sort((a, b) => b.also.length - a.also.length || b.time - a.time);
  const lead = ranked.find((s) => s.image && now - s.time < 6 * 3600_000) || ranked.find((s) => s.image) || ranked[0] || null;
  const rest = ranked.filter((s) => s !== lead);
  const top = rest.filter((s) => now - s.time < 12 * 3600_000).slice(0, 6);
  const used = new Set<FrontStory>([...(lead ? [lead] : []), ...top]);
  const sections = TOPICS.map((topic) => ({ topic, stories: stories.filter((s) => s.topic === topic && !used.has(s)).slice(0, 8) })).filter((s) => s.stories.length);
  return { lead, top, sections, publishers: [...new Set(items.map((i) => i.source))].sort(), newest: fresh[0]?.time || 0 };
}
