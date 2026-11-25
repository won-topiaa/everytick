/**
 * Liquidity moving in and out of pools, as a trader reads it (tested): which token, on which venue, how much in
 * dollars, and for a pull how much of the pool left. The events come from the holder index on our node (holders/
 * src/liq.rs); the server adds names and prices (features/spot/server/liquidity.ts).
 */
export const QUOTES: Record<string, { symbol: string; decimals: number; usd: boolean }> = {
  So11111111111111111111111111111111111111112: { symbol: "SOL", decimals: 9, usd: false },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: "USDC", decimals: 6, usd: true },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: "USDT", decimals: 6, usd: true },
};
/** pool programs we name; the pool address's own program, or one authority every pool of a program shares */
export const DEX_PROGRAMS: Record<string, string> = {
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": "Raydium", CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: "Raydium CPMM", CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: "Raydium CLMM",
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: "Meteora DLMM", cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: "Meteora DAMM", Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB: "Meteora DAMM",
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: "Orca", pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: "PumpSwap",
  dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN: "Meteora DBC", LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj: "LaunchLab",
};
export const DEX_AUTHORITIES: Record<string, string> = {
  "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1": "Raydium", GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL: "Raydium CPMM", HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC: "Meteora DAMM",
};

export interface RawLiq { seq: number; slot: number; at: number; sig: string; kind: "new" | "add" | "remove"; pool: string; legs: { mint: string; delta: string; after: string }[] }
export interface TokenFacts { symbol: string; name: string; icon: string | null; decimals: number; price: number | null }
export interface Liq {
  seq: number; at: number; sig: string; kind: "new" | "add" | "remove"; dex: string;
  mint: string; symbol: string; name: string; icon: string | null; quote: string;
  /** dollars of the move, counted twice the quote side (a pool holds equal value on both sides) */
  usd: number | null;
  /** for a pull: the share of the pool that left (quote side); for the others, null */
  share: number | null;
  /** the pool's size after, in dollars */
  poolUsd: number | null;
}

/** One event in a trader's terms, or null when it is not a pool we name or not worth saying. */
export function readLiq(e: RawLiq, dex: string | null, token: (mint: string) => TokenFacts | null, solUsd: number | null): Liq | null {
  if (!dex) return null;
  const q = e.legs.find((l) => QUOTES[l.mint]), t = e.legs.find((l) => !QUOTES[l.mint]);
  if (!q || !t) return null;
  const qq = QUOTES[q.mint], unit = qq.usd ? 1 : solUsd;
  const qAmt = (x: string) => Number(BigInt(x)) / 10 ** qq.decimals;
  const moved = Math.abs(qAmt(q.delta)), after = qAmt(q.after);
  const f = token(t.mint);
  return {
    seq: e.seq, at: e.at, sig: e.sig, kind: e.kind, dex, mint: t.mint, symbol: f?.symbol || t.mint.slice(0, 4) + "…", name: f?.name || "", icon: f?.icon ?? null, quote: qq.symbol,
    usd: unit ? 2 * moved * unit : null,
    share: e.kind === "remove" && moved + after > 0 ? moved / (moved + after) : null,
    poolUsd: unit ? 2 * after * unit : null,
  };
}

/** The words of an event: "New pool", "+$12K", "Pulled $85K (78%)". */
export const usdK = (n: number | null) => (n == null ? "" : n >= 1e6 ? "$" + (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? "$" + Math.round(n / 1e3) + "K" : "$" + Math.round(n));
export function liqWords(l: Liq): { what: string; size: string } {
  const k = (n: number | null) => (n == null ? "" : n >= 1e6 ? "$" + (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? "$" + Math.round(n / 1e3) + "K" : "$" + Math.round(n));
  if (l.kind === "new") return { what: "New pool", size: k(l.usd) };
  if (l.kind === "add") return { what: "Added", size: "+" + k(l.usd) };
  return { what: "Pulled", size: "−" + k(l.usd) + (l.share != null && l.share >= 0.01 ? " · " + Math.round(l.share * 100) + "%" : "") };
}

/** A pull worth an alert: most of a pool of real size left at once. */
export const isRugLike = (l: Liq) => l.kind === "remove" && (l.share ?? 0) >= 0.5 && (l.usd ?? 0) >= 20_000;
