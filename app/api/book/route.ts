import { indexer } from "@/features/perps/server/indexer";
import { json, findMarket } from "@/features/perps/server/util";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const s = findMarket(new URL(req.url).searchParams.get("market")); if (!s) return json({ error: "unknown market" }, 404);
  const ix = indexer(); const b = ix.book(s.cfg.symbol);
  return json({ market: s.cfg.symbol, time: Math.floor(Date.now() / 1000), slot: ix.slot, bids: b.bids, asks: b.asks, tickUsd: s.cfg.tickUsd, source: "fast-path maker slabs (fastDepth)" });
}
