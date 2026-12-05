/**
 * What one Ask costs, from the usage the Messages API reports (Claude Docs pricing, Haiku 5.5): input, 5-minute
 * cache writes, cache reads and output per million tokens, for prompts up to / over 100k tokens, plus $10 per
 * thousand web searches. Another model is priced high so the caps still hold.
 */
export const MAX_TOKENS = 500;
export const PRICES: Record<string, [Rates, Rates]> = { "claude-haiku-5-5": [[0.10, 0.125, 0.01, 0.50], [0.50, 0.625, 0.05, 2.50]] };
type Rates = [input: number, cacheWrite: number, cacheRead: number, output: number];
export const UNKNOWN_PRICE: Rates = [5.0, 6.25, 0.50, 25.0];
const LONG_PROMPT = 100_000;
export const WEB_SEARCH_USD = 0.01;
/** allowance for the results one web search adds to the prompt */
export const SEARCH_TOKENS = 30_000;
/**
 * Held against the month's cap while a question runs, and each question's own ceiling. The worst case it covers:
 * a ~8k-token prompt read twice around one search (2 × 8k + 30k tokens at the cache-write rate ≈ $0.006), 500
 * output tokens ($0.00025) and the search ($0.01), with room for one closing call without tools. It stays below
 * $30 / 1,000, so a full day's questions can always be held at once.
 */
export const RESERVE_USD = 0.025;

export interface Usage {
  input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number;
  web_search_requests?: number;
  /** the stream finished: otherwise the output is charged at the full cap */
  complete?: boolean;
}

export function cost(model: string, u: Usage): number {
  const uncached = u.input_tokens || 0, written = u.cache_creation_input_tokens || 0, read = u.cache_read_input_tokens || 0;
  const table = PRICES[model];
  const r = table ? table[uncached + written + read > LONG_PROMPT ? 1 : 0] : UNKNOWN_PRICE;
  const output = u.complete ? u.output_tokens || 0 : Math.max(MAX_TOKENS, u.output_tokens || 0);
  return (uncached * r[0] + written * r[1] + read * r[2] + output * r[3]) / 1e6 + (u.web_search_requests || 0) * WEB_SEARCH_USD;
}

/** a generous token count: UTF-8 bytes / 2 */
export const tokensOf = (...items: unknown[]) => items.reduce<number>((n, i) => n + Buffer.byteLength(typeof i === "string" ? i : JSON.stringify(i) ?? "") , 0) >> 1;

/** whether one more call keeps the question within `ceiling`, even writing its whole prompt to cache and filling the output cap */
export function affordable(model: string, spent: number, prompt: number, search: boolean, ceiling = RESERVE_USD): boolean {
  const worst = search ? { cache_creation_input_tokens: 2 * prompt + SEARCH_TOKENS, web_search_requests: 1 } : { cache_creation_input_tokens: prompt };
  return spent + cost(model, worst) <= ceiling;
}

/** a link the screen may show: https, a host, no user name or password in it */
export function safeUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length > 2048) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !!u.hostname && !u.username && !u.password;
  } catch { return false; }
}
