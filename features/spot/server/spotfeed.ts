/**
 * Local loopback client for Everytick Rust ultra-low-latency Yellowstone engine (`et-spotfeed :8925`).
 * Serves <2ms real on-chain OHLCV candles, live swap prints, pool lists, and SSE streams straight from RAM.
 * Negative-caches connection failures for 5s so regions without `:8925` incur zero latency overhead.
 */
import type { Bar } from "../../charts/server/bars";
import type { TapePrint } from "@/features/spot/model/tapeparse";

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

export async function spotfeedCandles(
  mint: string,
  interval: number,
  limit = 1000,
  before?: number,
): Promise<{ bars: Bar[]; complete: boolean } | null> {
  if (Date.now() < downUntil) return null;
  try {
    const qs = new URLSearchParams({ interval: String(interval), limit: String(limit) });
    if (before !== undefined) qs.set("before", String(before));
    const r = await fetch(`${SPOTFEED_URL}/v1/candles/${mint}?${qs.toString()}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(250),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { bars?: Bar[]; complete?: boolean };
    if (!Array.isArray(j?.bars)) return null;
    const bars = j.bars
      .filter((b) => b && b.open > 0 && b.close > 0 && b.high >= b.low && Number.isFinite(b.time))
      .sort((a, b) => a.time - b.time);
    return { bars, complete: Boolean(j.complete) };
  } catch {
    downUntil = Date.now() + 5_000;
    return null;
  }
}

export async function spotfeedPrints(mint: string, limit = 120): Promise<TapePrint[] | null> {
  if (Date.now() < downUntil) return null;
  try {
    const r = await fetch(`${SPOTFEED_URL}/v1/prints/${mint}?limit=${limit}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(200),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { prints?: TapePrint[] };
    if (!Array.isArray(j?.prints)) return null;
    return j.prints
      .filter((p) => p && typeof p.id === "string" && p.price > 0 && Number.isFinite(p.time))
      .sort((a, b) => a.time - b.time);
  } catch {
    downUntil = Date.now() + 5_000;
    return null;
  }
}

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
