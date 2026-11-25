import "server-only";
import { indexer } from "./indexer";
export const json = (v: unknown, status = 200) => Response.json(v, { status, headers: { "cache-control": "no-store" } });
/** Market lookup by symbol ("BTC-USDC"), ticker ("BTC", "xyz:TSLA"), base or market account. */
export function findMarket(q: string | null) {
  const ix = indexer(); if (!q) return ix.markets[0];
  return ix.bySymbol.get(q) ?? ix.markets.find((s) => s.cfg.ticker === q || s.cfg.base === q || s.cfg.market === q || s.cfg.symbol === q + "-USDC");
}
export const tickingEnabled = () => process.env.TICKING_ENABLED === "1";

