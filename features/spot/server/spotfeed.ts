/**
 * Local loopback client for Everytick Rust ultra-low-latency Yellowstone engine (`et-spotfeed :8925`).
 * Used for pool discovery only. Its raw OHLC and prints bypass Node's pool-price/trim/scale rules
 * and must not enter a chart (cbBTC fallback history corruption, 2026-12-07).
 * Negative-caches connection failures for 5s so regions without `:8925` incur zero latency overhead.
 */

export const SPOTFEED_URL = (process.env.ET_SPOTFEED_URL || "http://127.0.0.1:8925").replace(/\/$/, "");

export interface SpotFeedToken {
  mint: string;
  price: number | null;
  mcap: number | null;
  liqUsd: number | null;
  curve: number | null;
  pools: string[];
  launchpad?: string | null;
  graduatedPool?: string | null;
  lastSlot: number;
  updatedAt: number;
}

let downUntil = 0;

export async function spotfeedToken(mint: string): Promise<SpotFeedToken | null> {
  if (Date.now() < downUntil) return null;
  try {
    const r = await fetch(`${SPOTFEED_URL}/v1/token/${mint}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(200),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as SpotFeedToken;
    return j?.mint ? j : null;
  } catch {
    downUntil = Date.now() + 5_000;
    return null;
  }
}
