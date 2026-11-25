import { json, findMarket, tickingEnabled } from "@/features/perps/server/util";
export const dynamic = "force-dynamic";
/** Old build's integration point for the Ticking chart: a short-lived market token for the display trades API. TICKING_ENABLED=1 turns it on. */
export async function GET(req: Request) {
  if (!tickingEnabled()) return json({ error: "ticking integration disabled (set TICKING_ENABLED=1)" }, 404);
  const s = findMarket(new URL(req.url).searchParams.get("market")); if (!s) return json({ error: "unknown market" }, 404);
  return json({ token: "td_m_" + s.cfg.symbol, market: s.cfg.symbol, expires: Math.floor(Date.now() / 1000) + 300 });
}
