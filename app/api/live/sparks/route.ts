import { live } from "@/features/perps/server/live";
import { shared } from "@/lib/server/shared";
export const dynamic = "force-dynamic";

/**
 * 24 hourly closes per market for the screener's sparklines. Built lazily, a few markets at a time,
 * from the same hourly feed the chart uses; served from memory for five minutes. Markets that are not
 * ready yet are simply missing from the answer, so the screener fills in on its next poll.
 */
interface Cache { at: Map<string, number>; rows: Map<string, number[]>; building: boolean }
const cache = () => shared<Cache>("sparks", () => ({ at: new Map(), rows: new Map(), building: false }));
const TTL = 5 * 60_000;
const CONCURRENCY = 4;

async function build(symbols: string[]) {
  const c = cache();
  if (c.building) return;
  c.building = true;
  try {
    const hub = live();
    const due = symbols.filter((s) => Date.now() - (c.at.get(s) || 0) > TTL);
    for (let i = 0; i < due.length; i += CONCURRENCY) {
      await Promise.all(due.slice(i, i + CONCURRENCY).map(async (symbol) => {
        try {
          const bars = await hub.candles(symbol, 3600, false, false);
          const closes = bars.slice(-25).map((b) => +b.close);
          if (closes.length >= 2) c.rows.set(symbol, closes);
        } catch { /* leave the old row */ }
        c.at.set(symbol, Date.now());
      }));
    }
  } finally { c.building = false; }
}

export async function GET() {
  const hub = live();
  await hub.ensureStats().catch(() => undefined);
  const symbols = hub.list().map((m) => m.symbol);
  const c = cache();
  const stale = symbols.some((s) => Date.now() - (c.at.get(s) || 0) > TTL);
  if (stale) {
    // first call waits briefly so a fresh page is not empty; later calls answer from memory
    const first = c.rows.size === 0;
    const job = build(symbols);
    if (first) await Promise.race([job, new Promise((ok) => setTimeout(ok, 2500))]);
  }
  const rows: Record<string, number[]> = {};
  for (const s of symbols) { const r = c.rows.get(s); if (r) rows[s] = r; }
  return Response.json({ rows, complete: Object.keys(rows).length >= symbols.length }, { headers: { "cache-control": "no-store" } });
}
