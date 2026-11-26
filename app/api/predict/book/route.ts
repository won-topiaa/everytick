import { egressFetch } from "@/lib/server/egress";

export const dynamic = "force-dynamic";

type BookLevel = { price: number; size: number };
const cache = new Map<string, { at: number; bids: BookLevel[]; asks: BookLevel[] }>();

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const provider = q.get("provider") === "kalshi" ? "kalshi" : "polymarket";
  const token = (q.get("token") || "").trim();
  const ticker = (q.get("ticker") || "").trim();
  const key = provider + ":" + (token || ticker);
  if (!token && !ticker) return Response.json({ bids: [], asks: [] });
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 5000) return Response.json({ bids: hit.bids, asks: hit.asks }, { headers: { "cache-control": "no-store" } });
  try {
    let bids: BookLevel[] = [], asks: BookLevel[] = [];
    if (provider === "polymarket" && /^\d{6,90}$/.test(token)) {
      const r = await egressFetch("https://clob.polymarket.com/book?token_id=" + encodeURIComponent(token), { lane: "trade", timeoutMs: 5000 });
      if (r.ok) {
        const j = (await r.json().catch(() => null)) as { bids?: { price: string; size: string }[]; asks?: { price: string; size: string }[] } | null;
        bids = (j?.bids || []).map((x) => ({ price: Number(x.price), size: Number(x.size) })).filter((x) => x.price > 0 && x.size > 0).sort((a, b) => b.price - a.price).slice(0, 8);
        asks = (j?.asks || []).map((x) => ({ price: Number(x.price), size: Number(x.size) })).filter((x) => x.price > 0 && x.size > 0).sort((a, b) => a.price - b.price).slice(0, 8);
      }
    } else if (provider === "kalshi" && /^[A-Z0-9][A-Z0-9.\-]{0,79}$/.test(ticker)) {
      const r = await egressFetch("https://api.elections.kalshi.com/trade-api/v2/markets/" + encodeURIComponent(ticker) + "/orderbook?depth=8", { lane: "trade", timeoutMs: 5000 });
      if (r.ok) {
        const j = (await r.json().catch(() => null)) as { orderbook?: { yes?: [number, number][]; no?: [number, number][] } } | null;
        bids = (j?.orderbook?.yes || []).map(([p, s]) => ({ price: p / 100, size: s })).filter((x) => x.price > 0 && x.size > 0).sort((a, b) => b.price - a.price).slice(0, 8);
        asks = (j?.orderbook?.no || []).map(([p, s]) => ({ price: (100 - p) / 100, size: s })).filter((x) => x.price > 0 && x.size > 0).sort((a, b) => a.price - b.price).slice(0, 8);
      }
    }
    if (cache.size > 500) cache.clear();
    cache.set(key, { at: Date.now(), bids, asks });
    return Response.json({ bids, asks }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ bids: [], asks: [] }, { headers: { "cache-control": "no-store" } });
  }
}
