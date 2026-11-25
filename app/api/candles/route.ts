import { indexer } from "@/features/perps/server/indexer";
import { json, findMarket } from "@/features/perps/server/util";
import { cap } from "@/lib/bounded";
export const dynamic = "force-dynamic";
// Same intervals (seconds) as the old build; 1, 5, 15 s and sub-minute series are served from the 1m store.
const OK = [60, 300, 900, 3600, 14400, 86400];
const tcache = new Map<string, { at: number; c: any[] }>();
/** Ticking bridge (old build's TICKING_BRIDGE): GET {bridge}/hyperliquid/candles?market=HL-<ref>&interval=<s>&limit=500. Off when unset. */
async function ticking(ref: string, iv: number) {
  const bridge = process.env.TICKING_BRIDGE?.trim(); if (!bridge) return null;
  const k = ref + ":" + iv, hit = tcache.get(k); if (hit && Date.now() - hit.at < 15_000) return hit.c;
  try {
    const r = await fetch(`${bridge}/hyperliquid/candles?market=${encodeURIComponent("HL-" + ref)}&interval=${iv}&limit=500`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return hit?.c ?? null;
    const j = await r.json(); if (!Array.isArray(j?.candles)) return hit?.c ?? null;
    const c = j.candles.map((x: any) => ({ time: x.time, open: x.open, high: x.high, low: x.low, close: x.close, volume: x.volume ?? 0, count: x.count }));
    cap(tcache.set(k, { at: Date.now(), c }), 2000); return c;
  } catch { return hit?.c ?? null; }
}
export async function GET(req: Request) {
  const u = new URL(req.url); const s = findMarket(u.searchParams.get("market")); if (!s) return json({ error: "unknown market" }, 404);
  let iv = Number(u.searchParams.get("interval") ?? 60); if (iv < 60 && [1, 5, 15].includes(iv)) iv = iv * 60; // accept minutes too
  if (!OK.includes(iv)) return json({ error: "interval must be one of " + OK.join(",") + " (seconds)" }, 400);
  const series = u.searchParams.get("series") ?? "mark";
  const identity = { network: "solana", venue: "everytick", market: s.cfg.symbol, marketAccount: s.cfg.market, quoteSymbol: "USD", series };
  if (series === "ticking") {
    const c = await ticking(s.cfg.ticker, iv);
    return json({ identity, interval: iv, source: c ? "Ticking" : process.env.TICKING_BRIDGE ? "Ticking (unavailable)" : "Ticking (TICKING_BRIDGE not set)", candles: c ?? [] });
  }
  const candles = indexer().candles(s.cfg.symbol, iv, series === "trade" ? "trade" : "mark");
  return json({ identity, interval: iv, source: series === "trade" ? "on-chain fills (program logs)" : "on-chain mark price (market account, polled) + fill volume", candles });
}
