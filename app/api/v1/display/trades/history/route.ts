import { json, findMarket, tickingEnabled } from "@/features/perps/server/util";
import { displayTrades, meta, marketFrom } from "@/features/perps/server/display";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  if (!tickingEnabled()) return json({ error: "disabled" }, 404);
  const s = findMarket(marketFrom(req)); if (!s) return json({ error: "unknown market" }, 404);
  const u = new URL(req.url); const before = Number(u.searchParams.get("before") || 0); const lim = Math.min(100, Number(u.searchParams.get("limit") || 100));
  const t = displayTrades(s.cfg, before ? s.trades.filter((x) => x.slot < before) : s.trades).slice(0, lim);
  return json({ ...meta(s.cfg), trades: t, nextBefore: t.length ? t[t.length - 1].slot : null });
}
