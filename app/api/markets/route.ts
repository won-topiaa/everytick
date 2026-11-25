import { indexer } from "@/features/perps/server/indexer";
import { json } from "@/features/perps/server/util";
export const dynamic = "force-dynamic";
export async function GET() {
  const ix = indexer();
  return json({ at: Date.now() / 1000, slot: ix.slot, markets: ix.markets.map((s) => ({ ...s.cfg, stale: ix.isStale(s) })),
    ticking: { bridge: !!process.env.TICKING_BRIDGE, enabled: process.env.TICKING_ENABLED === "1" } });
}
