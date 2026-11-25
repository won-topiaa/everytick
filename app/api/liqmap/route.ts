import { json, findMarket } from "@/features/perps/server/util";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const s = findMarket(new URL(req.url).searchParams.get("market")); if (!s) return json({ error: "unknown market" }, 404);
  return json({ market: s.cfg.symbol, at: s.liq?.at ?? null, tickUsd: s.cfg.tickUsd,
    entries: (s.liq?.entries ?? []).map((e) => ({ px: e.px * s.cfg.tickUsd, lots: e.lots, usd: e.lots * e.px * 1e-6, side: e.side })),
    source: "getProgramAccounts(User, 2048 B) + SDK liquidationPrice, refreshed every 30 s" });
}
