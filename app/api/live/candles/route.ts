import { live, matchSymbol } from "@/features/perps/server/live";
import { INTERVALS } from "@/features/perps/server/livemarket";
import type { Bar } from "@/features/charts/server/bars";
import { cachedJson } from "@/lib/server/memo";
export const dynamic = "force-dynamic";

/** Columnar: one array per field, about a third of the row form before gzip. `?rows=1` keeps the old shape. */
function columns(bars: Bar[]) {
  const t: number[] = [], o: number[] = [], h: number[] = [], l: number[] = [], c: number[] = [], v: number[] = [], n: number[] = [];
  for (const b of bars) { t.push(b.time); o.push(b.open); h.push(b.high); l.push(b.low); c.push(b.close); v.push(+b.volume.toFixed(2)); n.push(b.count); }
  return { t, o, h, l, c, v, n };
}

export async function GET(req: Request) {
  const u = new URL(req.url);
  const hub = live();
  const symbol = matchSymbol(u.searchParams.get("symbol") || "");
  const sec = Number(u.searchParams.get("interval") || 60);
  const rows = u.searchParams.get("rows") === "1";
  // ?before=<unix seconds>: the page of history just older than that bar, for a chart being scrolled back
  const before = Number(u.searchParams.get("before") || 0);
  if (!INTERVALS.some(i => i.sec === sec) || (u.searchParams.has("before") &&
      (!Number.isSafeInteger(before) || before <= 0 || before > Math.ceil(Date.now() / 1000)))) {
    return Response.json({ error: "Invalid chart interval or history cursor" }, { status: 400 });
  }
  if (before > 0) {
    try {
      const at = Math.ceil(before / sec) * sec;
      const key = symbol + ":" + sec;
      const source = hub.chartFrom.get(key) === "feed" ? hub.chartSeries.get(key) : hub.chartFrom.get(key);
      const reading = cachedJson("candles-older:" + key + ":" + source + ":" + at, 60_000, async () => {
        const page = await hub.older(symbol, sec, at);
        return { symbol, interval: sec, cols: columns(page.bars), more: page.more, nextBefore: page.nextBefore };
      });
      // Let the shared read finish for the next attempt when the venue queue outlasts this HTTP request.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const asyncPage = u.searchParams.get("defer") === "1";
        return await Promise.race([reading, new Promise<Response>(resolve => {
          timer = setTimeout(() => resolve(Response.json(
            { symbol, interval: sec, cols: columns([]), pending: true, more: true },
            { status: asyncPage ? 202 : 503, headers: { "retry-after": "2", "cache-control": "no-store" } },
          )), asyncPage ? 2500 : 22_000);
        })]);
      } finally { clearTimeout(timer); }
    } catch {
      return Response.json({ symbol, interval: sec, cols: columns([]), more: true }, { status: 503, headers: { "retry-after": "2", "cache-control": "no-store" } });
    }
  }
  try {
    const opening = !rows && sec >= 60 && sec < 86400 && u.searchParams.get("view") === "opening";
    return await cachedJson("candles:" + symbol + ":" + sec + ":" + rows + ":" + opening, 300, async () => {
      const candles = await hub.candles(symbol, sec);
      const src = hub.chartFrom.get(symbol + ":" + sec);
      const feed = src === "feed" ? "reference" : src === "mark" ? "mark" : "trades";
      const note = hub.chartNote.get(symbol + ":" + sec) || "";
      return rows ? { symbol, interval: sec, candles, feed, note } : { symbol, interval: sec, cols: columns(opening ? candles.slice(-480) : candles), feed, note };
    });
  } catch {
    return Response.json({ symbol, interval: sec, candles: [] }, { status: 503 });
  }
}
