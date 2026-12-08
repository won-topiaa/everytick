import type { Quote } from "@/features/spot/swapclient";
const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export interface QuoteKeyOpts {
  inputMint: string;
  outputMint: string;
  atoms: number;
  slippageBps: number;
}

interface Entry {
  at: number;
  promise: Promise<Quote | null>;
  data?: Quote | null;
}

const CACHE = new Map<string, Entry>();
const TTL_MS = 4500;
const MAX_ENTRIES = 40;

export function quoteCacheKey(opts: QuoteKeyOpts): string {
  return `${opts.inputMint}:${opts.outputMint}:${opts.atoms}:${opts.slippageBps}`;
}

/**
 * Pre-warms `/api/swap/quote` in RAM (4.5s TTL) on Buy-button / card hover so 1-click Instant Buy
 * and Trade screen initial quotes resolve in 0ms without a second network round-trip.
 */
export function prefetchSwapQuote(
  opts: QuoteKeyOpts,
  fetcher: typeof fetch = fetch,
): Promise<Quote | null> {
  if (!(opts.atoms > 0) || !opts.inputMint || !opts.outputMint || opts.inputMint === opts.outputMint) {
    return Promise.resolve(null);
  }
  const key = quoteCacheKey(opts);
  const now = Date.now();
  const hit = CACHE.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.promise;

  const url = `/api/swap/quote?in=${encodeURIComponent(opts.inputMint)}&out=${encodeURIComponent(opts.outputMint)}&amount=${opts.atoms}&slippageBps=${opts.slippageBps}`;
  const promise: Promise<Quote | null> = fetcher(url, { cache: "no-store" })
    .then(async (r) => {
      if (!r.ok) return null;
      const j = (await r.json()) as Quote & { error?: string };
      if (!j || j.error || !j.outAmount) return null;
      const cur = CACHE.get(key);
      if (cur && cur.promise === promise) cur.data = j;
      return j;
    })
    .catch(() => {
      const cur = CACHE.get(key);
      if (cur && cur.promise === promise) CACHE.delete(key);
      return null;
    });

  if (CACHE.size >= MAX_ENTRIES) {
    const oldest = CACHE.keys().next().value;
    if (oldest) CACHE.delete(oldest);
  }
  CACHE.set(key, { at: now, promise });
  return promise;
}

/** Consumes a fresh (<4.5s) prefetched quote or awaits its in-flight request in 0ms extra wait. */
export async function takeWarmQuote(opts: QuoteKeyOpts): Promise<Quote | null> {
  const key = quoteCacheKey(opts);
  const hit = CACHE.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) {
    CACHE.delete(key);
    return null;
  }
  if (hit.data !== undefined) return hit.data;
  return hit.promise;
}

export function warmBuyQuote(mint: string, unit: "SOL" | "USD", amount: number, slippageBps: number) {
  if (!mint || !(amount > 0)) return;
  const inputMint = unit === "SOL" ? SOL_MINT : USDC;
  const inDec = unit === "SOL" ? 9 : 6;
  const atoms = Math.max(1, Math.floor(amount * 10 ** inDec));
  void prefetchSwapQuote({ inputMint, outputMint: mint, atoms, slippageBps });
}

export function clearQuoteCacheForTest() {
  CACHE.clear();
}
