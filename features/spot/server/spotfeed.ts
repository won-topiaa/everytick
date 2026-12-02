/**
 * Local loopback client for Everytick's Rust ultra-low-latency on-chain services on `et-node`:
 *  1. `et-spotfeed` (`127.0.0.1:8925`): Always-on Yellowstone gRPC PROCESSED all-DEX spot indexer
 *     (Pump.fun, PumpSwap, Raydium, Meteora, Orca, Token-2022) serving <2ms OHLCV candles, live
 *     token metrics, and real-time trade streams.
 *  2. `et-holders` (`127.0.0.1:8920`): Real-time RocksDB + Yellowstone token holder index
 *     serving 1ms holder counts, dev %, and top-10 concentration.
 */
import type { Bar } from "../../charts/server/bars";

export const SPOTFEED_URL = (process.env.ET_SPOTFEED_URL || "http://127.0.0.1:8925").replace(/\/$/, "");
export const HOLDERS_URL = (process.env.ET_HOLDERS_URL || "http://127.0.0.1:8920").replace(/\/$/, "");

export interface SpotFeedToken {
  mint: string;
  price: number | null;
  priceSol?: number | null;
  solUsd?: number | null;
  mcap: number | null;
  liqUsd: number | null;
  curve: number | null;
  vol5m: number;
  vol1h: number;
  vol24h: number;
  buys5m: number;
  sells5m: number;
  buys1h: number;
  sells1h: number;
  traders1h: number;
  pools: string[];
  launchpad?: string | null;
  graduatedPool?: string | null;
  lastSlot: number;
  updatedAt: number;
}

export interface LocalHolderSummary {
  mint: string;
  slot: number;
  holders: number;
  totalSupplyRaw: string;
  top10Pct: number | null;
  devPct: number | null;
  topRows: { owner: string; raw: string; rank: number }[];
}

// Fast negative-cache so when et-spotfeed is not running yet (e.g. during staged rollout),
// we incur zero repeated connection-refused latency on hot paths.
let spotfeedDownUntil = 0;
let holdersDownUntil = 0;

export async function spotfeedCandles(
  mint: string,
  interval: number,
  limit = 1000,
  before?: number,
): Promise<{ bars: Bar[]; complete: boolean; solUsd?: number } | null> {
  if (Date.now() < spotfeedDownUntil) return null;
  try {
    const qs = new URLSearchParams({ interval: String(interval), limit: String(limit) });
    if (before !== undefined) qs.set("before", String(before));
    const r = await fetch(`${SPOTFEED_URL}/v1/candles/${mint}?${qs.toString()}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(400),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { bars?: Bar[]; complete?: boolean; solUsd?: number };
    if (!Array.isArray(j?.bars)) return null;
    return { bars: j.bars, complete: Boolean(j.complete), solUsd: j.solUsd };
  } catch {
    spotfeedDownUntil = Date.now() + 5_000;
    return null;
  }
}

export async function spotfeedToken(mint: string): Promise<SpotFeedToken | null> {
  if (Date.now() < spotfeedDownUntil) return null;
  try {
    const r = await fetch(`${SPOTFEED_URL}/v1/token/${mint}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(300),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as SpotFeedToken;
    return j?.mint ? j : null;
  } catch {
    spotfeedDownUntil = Date.now() + 5_000;
    return null;
  }
}

export async function spotfeedPrints(mint: string, limit = 60): Promise<unknown[] | null> {
  if (Date.now() < spotfeedDownUntil) return null;
  try {
    const r = await fetch(`${SPOTFEED_URL}/v1/prints/${mint}?limit=${limit}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(300),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { prints?: unknown[] };
    return Array.isArray(j?.prints) ? j.prints : null;
  } catch {
    spotfeedDownUntil = Date.now() + 5_000;
    return null;
  }
}

export async function spotfeedSolUsd(): Promise<number | null> {
  if (Date.now() < spotfeedDownUntil) return null;
  try {
    const r = await fetch(`${SPOTFEED_URL}/v1/sol`, {
      cache: "no-store",
      signal: AbortSignal.timeout(250),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { usd?: number };
    return typeof j?.usd === "number" && j.usd > 0 ? j.usd : null;
  } catch {
    spotfeedDownUntil = Date.now() + 5_000;
    return null;
  }
}

export async function localHolderSummary(
  mint: string,
  dev?: string | null,
): Promise<LocalHolderSummary | null> {
  if (Date.now() < holdersDownUntil) return null;
  try {
    const r = await fetch(`${HOLDERS_URL}/holders/${mint}?limit=12`, {
      cache: "no-store",
      signal: AbortSignal.timeout(350),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as {
      mint?: string;
      slot?: number;
      holders?: number;
      all?: string;
      top10?: string;
      rows?: { owner: string; raw: string; rank: number }[];
    };
    if (!j || typeof j.holders !== "number") return null;
    const total = j.all ? BigInt(j.all) : 0n;
    const top10 = j.top10 ? BigInt(j.top10) : 0n;
    const top10Pct = total > 0n ? Number((top10 * 10_000n) / total) / 100 : null;
    let devPct: number | null = null;
    if (dev && total > 0n && Array.isArray(j.rows)) {
      const hit = j.rows.find((row) => row.owner === dev);
      if (hit?.raw) {
        devPct = Number((BigInt(hit.raw) * 10_000n) / total) / 100;
      }
    }
    return {
      mint,
      slot: j.slot || 0,
      holders: j.holders,
      totalSupplyRaw: j.all || "0",
      top10Pct,
      devPct,
      topRows: Array.isArray(j.rows) ? j.rows : [],
    };
  } catch {
    holdersDownUntil = Date.now() + 5_000;
    return null;
  }
}
