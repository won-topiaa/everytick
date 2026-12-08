/**
 * An interest rate as chart candles (features/charts/model/rates.ts), for comparing on a chart: `?id=DGS10`,
 * newest page, or `&before=<seconds>` for the page before (the chart's history pager). FRED's daily figures, and
 * for the Treasury yields the live market after the last of them.
 */
import { encodeCandles } from "@/features/charts/model/columns";
import { RATES, liveBars, liveCandle, rateBars, rateId, ratePage } from "@/features/charts/model/rates";
import { readRate } from "@/features/charts/server/rates";
import { liveOracle, liveTrades } from "@/features/charts/server/ratelive";
import type { Bar } from "@/features/charts/server/bars";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const rate = RATES.find((r) => r.id === q.get("id"));
  if (!rate) return Response.json({ error: "unknown rate" }, { status: 404 });
  const before = Math.max(0, Math.floor(Number(q.get("before")) || 0));
  const interval = Number(q.get("interval")) || 86400;
  const obs = await readRate(rate.id);
  if (!obs.length) return Response.json({ error: "rate unavailable" }, { status: 503 });
  let bars = rateBars(obs);
  const last = bars[bars.length - 1]?.time ?? 0;
  let live = false;
  // the live part only after the last FRED figure (seven days at most), and only for a page that reaches it
  if (rate.live && last && (!before || before > last)) {
    const c = liveCandle(interval), from = Math.max(last, Math.floor(Date.now() / 1000) - 7 * 86_400);
    const [trades, oracle] = await Promise.all([liveTrades(rate.live, c.name, from), liveOracle(rate.live)]);
    const extra = liveBars(from, trades, oracle, c.sec);
    if (extra.length) { bars = [...bars, ...extra]; live = true; }
  }
  const page = ratePage(bars, before);
  return Response.json({ symbol: rateId(rate.id), interval, cols: encodeCandles(page.bars as Bar[]), more: page.more, feed: live ? "fred+hyperliquid" : "fred" },
    { headers: { "cache-control": live ? "no-store" : "public, max-age=300" } });
}
