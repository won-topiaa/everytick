/**
 * A prediction market's chance over time, read from where it trades: Polymarket's public prices-history (by the
 * market's YES token) and Kalshi's public candlesticks (by series and ticker). Public market data, read the same
 * for every visitor, so it is read here once a minute and shared; trading itself never passes through us
 * (features/predict/model/predict.ts).
 */
import "server-only";
import { fromKalshi, fromPolymarket, type HistoryKey, type Point, type Range } from "../model/predict";

const POLY = { "1d": { interval: "1d", fidelity: 10 }, "1w": { interval: "1w", fidelity: 60 }, "1m": { interval: "1m", fidelity: 240 }, all: { interval: "max", fidelity: 1440 } } as const;
/** Kalshi offers 1-minute, hourly and daily candles */
const KALSHI = { "1d": { span: 86_400, period: 60 }, "1w": { span: 7 * 86_400, period: 60 }, "1m": { span: 30 * 86_400, period: 1440 }, all: { span: 3 * 365 * 86_400, period: 1440 } } as const;

const kept = new Map<string, { at: number; pts: Point[] }>();
export async function history(key: HistoryKey, range: Range): Promise<Point[]> {
  const id = key.provider === "polymarket" ? "p:" + key.token : "k:" + key.series + ":" + key.ticker;
  const k = id + ":" + range, had = kept.get(k);
  if (had && Date.now() - had.at < 60_000) return had.pts;
  let url: string;
  if (key.provider === "polymarket") {
    const r = POLY[range];
    url = "https://clob.polymarket.com/prices-history?market=" + encodeURIComponent(key.token) + "&interval=" + r.interval + "&fidelity=" + r.fidelity;
  } else {
    const r = KALSHI[range], now = Math.floor(Date.now() / 1000);
    url = "https://api.elections.kalshi.com/trade-api/v2/series/" + encodeURIComponent(key.series) + "/markets/" + encodeURIComponent(key.ticker) + "/candlesticks?start_ts=" + (now - r.span) + "&end_ts=" + now + "&period_interval=" + r.period;
  }
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000), headers: { accept: "application/json", "user-agent": "everytick/1.0 (+https://everytick.xyz)" } });
  if (!res.ok) throw new Error("history " + res.status);
  const j = await res.json();
  const pts = key.provider === "polymarket" ? fromPolymarket(j) : fromKalshi(j);
  if (kept.size > 2000) for (const old of [...kept.keys()].slice(0, 500)) kept.delete(old);
  kept.set(k, { at: Date.now(), pts });
  return pts;
}
