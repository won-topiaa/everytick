import { history } from "@/features/predict/server/history";
import { isRange, type HistoryKey } from "@/features/predict/model/predict";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/** GET ?p=polymarket&token=… or ?p=kalshi&series=…&ticker=…, and &range=1d|1w|1m|all: the chance over time. */
export async function GET(req: Request) {
  if (!allow("predict:" + clientIp(req), 1, 5, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  const q = new URL(req.url).searchParams;
  const range = q.get("range") || "1w";
  if (!isRange(range)) return Response.json({ error: "range" }, { status: 400 });
  let key: HistoryKey | null = null;
  const token = q.get("token") || "", series = q.get("series") || "", ticker = q.get("ticker") || "";
  if (q.get("p") === "polymarket" && /^\d{6,90}$/.test(token)) key = { provider: "polymarket", token };
  else if (q.get("p") === "kalshi" && /^[A-Z0-9][A-Z0-9.\-]{0,39}$/.test(series) && /^[A-Z0-9][A-Z0-9.\-]{0,79}$/.test(ticker)) key = { provider: "kalshi", series, ticker };
  if (!key) return Response.json({ error: "market" }, { status: 400 });
  try {
    const points = await history(key, range);
    return Response.json({ points }, { headers: { "cache-control": "public, max-age=30" } });
  } catch {
    return Response.json({ points: [], error: "The venue's history is not answering right now." }, { status: 502 });
  }
}
