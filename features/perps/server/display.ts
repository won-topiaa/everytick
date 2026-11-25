import "server-only";
// Ticking display API (same shapes as the old build): this venue's fills for a Ticking chart service to pull.
import type { Trade } from "./indexer";
import type { MarketCfg } from "../model/chain";
export function displayTrades(c: MarketCfg, ts: Trade[]) {
  const seen = new Map<string, number>(); const out: any[] = [];
  for (const t of ts) { const n = seen.get(t.sig) ?? 0; seen.set(t.sig, n + 1);
    const price = t.px * c.tickUsd, base = t.qty * c.lotBase;
    out.push({ identity: `${t.sig}:${n}`, slot: t.slot, time: t.time, signature: t.sig, price, base_volume: base, quote_volume: price * base,
      side: t.takerBid ? "buy" : "sell", taker: t.taker, maker: t.maker, pool: c.market });
    if (out.length >= 100) break; }
  return out;
}
export const meta = (c: MarketCfg) => ({ identity: { network: "exchange", venue: "solana", market: c.symbol, marketAccount: c.market, quoteMint: "USDC" }, quote: "USDC", source: "solana", live: true });
/** market from ?market= or "Authorization: Bearer td_m_<symbol>" (the token /api/ticking-fills-token hands out). */
export function marketFrom(req: Request) {
  const q = new URL(req.url).searchParams.get("market"); if (q) return q;
  const m = /^Bearer td_m_([A-Za-z0-9._:-]{1,40})$/.exec(req.headers.get("authorization") || ""); return m ? m[1] : null;
}
