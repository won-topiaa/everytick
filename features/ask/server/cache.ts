/**
 * Recent answers to opening questions (no earlier turns). The same wording in the same language about the same
 * token, interval, latest candle and headlines within five minutes is answered again at no cost. Follow-ups,
 * answers cut short and answers whose web search failed are not kept. An answer written from the asker's own data
 * (their trades, balance or drawings) is kept under their wallet (`owner`, a hash) and never given to anyone else.
 */
export interface Source { title: string; url: string }
export interface Cached { text: string; note: string | null; sources: Source[] }

const TTL_MS = 300_000, SIZE = 200;

export function cacheKey(k: { ko: boolean; question: string; mint: string; interval: number; lastCandle: number | null; headlines: string; range: string; owner: string | null }): string {
  const q = k.question.normalize("NFKC").toLowerCase().replace(/[\s?？.!。~,]+/g, " ").trim();
  return JSON.stringify([k.ko ? "ko" : "en", q, k.mint, k.interval, k.lastCandle, k.headlines, k.range, k.owner]);
}

export class AnswerCache {
  private items = new Map<string, { at: number; value: Cached }>();
  private ttl: number;
  private size: number;
  constructor(ttl = TTL_MS, size = SIZE) { this.ttl = ttl; this.size = size; }
  get(key: string, now = Date.now()): Cached | null {
    const hit = this.items.get(key);
    if (hit && now - hit.at < this.ttl) return hit.value;
    this.items.delete(key);
    return null;
  }
  put(key: string, value: Cached, now = Date.now()) {
    for (const [k, v] of this.items) if (now - v.at >= this.ttl) this.items.delete(k);
    while (this.items.size >= this.size) this.items.delete(this.items.keys().next().value!);
    this.items.set(key, { at: now, value });
  }
}
