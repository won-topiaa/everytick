/**
 * Market data from the other Solana perp venues we trade on, cached briefly: Jupiter Perps from its public API
 * (perps-api.jup.ag, no key) and GMX-Solana from its pools on chain. A venue that does not answer keeps its last
 * numbers for a few minutes and is marked stale; it never takes the table down.
 */
import "server-only";
import { compare, fromGmx, fromJupiter, fromPhoenix, VENUES, type Quote, type Row, type VenueId } from "@/features/perps/model/venues";
import { live } from "./live";
import { ensureLiveMarkets } from "./marketlist";
import { ROLE } from "../../../lib/server/role";
import { egressFetch } from "../../../lib/server/egress";
import { gmxMarkets } from "./venuetrade/gmx";

const UA = "everytick/1.0 (+https://everytick.xyz)";
async function get(url: string, ms = 6000): Promise<unknown | null> {
  try {
    const r = await egressFetch(url, { lane: "trade", timeoutMs: ms, headers: { accept: "application/json", "user-agent": UA } });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
interface Kept { at: number; quotes: Quote[] }
const kept = new Map<VenueId, Kept>();
const busy = new Map<VenueId, Promise<void>>();
const FRESH: Record<VenueId, number> = { phoenix: 2000, jupiter: 10_000, gmx: 20_000 };
const KEEP_MS = 5 * 60_000;

const JUP_MARKETS: [string, string][] = [["SOL", "So11111111111111111111111111111111111111112"], ["ETH", "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs"], ["BTC", "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh"]];

async function read(id: VenueId): Promise<Quote[] | null> {
  if (id === "phoenix") {
    // the market list lives in the web process; the worker asks it over loopback
    type M = Parameters<typeof fromPhoenix>[0];
    let rows: M = [];
    if (ROLE === "worker") { rows = (await ensureLiveMarkets().catch(() => [])) as unknown as M; }
    else { try { rows = live().list() as unknown as M; } catch { rows = []; } }
    return rows.length ? fromPhoenix(rows) : null;
  }
  if (id === "gmx") {
    const rows = await gmxMarkets();
    return rows.length ? fromGmx(rows) : null;
  }
  // the pool's borrow rates come with the price; a missing pool read leaves the borrow unknown, not the market
  const stats = await Promise.all(JUP_MARKETS.map(async ([symbol, mint]) => {
    const [st, pool] = await Promise.all([get("https://perps-api.jup.ag/v1/market-stats?mint=" + mint), get("https://perps-api.jup.ag/v1/pool-info?mint=" + mint).catch(() => null)]);
    return { symbol, stats: st, pool };
  }));
  const q = fromJupiter(stats);
  return q.length ? q : null;
}
function refresh(id: VenueId): Promise<void> {
  let p = busy.get(id);
  if (!p) {
    p = read(id).then((q) => { if (q) kept.set(id, { at: Date.now(), quotes: q }); }).catch(() => undefined).finally(() => busy.delete(id));
    busy.set(id, p);
  }
  return p;
}

export interface VenuesPayload {
  time: number;
  venues: { id: VenueId; name: string; model: string; url: string; note: string; markets: number; vol24h: number; oiUsd: number; ageMs: number | null; stale: boolean }[];
  rows: Row[];
}
export async function venuesBoard(): Promise<VenuesPayload> {
  const now = Date.now();
  // wait for a venue we have nothing usable from (never read, or last read too long ago to show); refresh the others behind the answer
  await Promise.all(VENUES.map((v) => {
    const k = kept.get(v.id);
    if (!k || now - k.at > KEEP_MS) return Promise.race([refresh(v.id), new Promise((r) => setTimeout(r, v.id === "gmx" ? 12_000 : 5000))]);
    if (now - k.at > FRESH[v.id]) void refresh(v.id);
    return null;
  }));
  const quotes: Quote[] = [];
  const venues = VENUES.map((v) => {
    const k = kept.get(v.id);
    const usable = k && Date.now() - k.at < KEEP_MS ? k.quotes : [];
    quotes.push(...usable);
    return { ...v, markets: usable.length, vol24h: usable.reduce((s, q) => s + (q.vol24h || 0), 0), oiUsd: usable.reduce((s, q) => s + (q.oiUsd || 0), 0), ageMs: k ? Date.now() - k.at : null, stale: !k || Date.now() - k.at > 30_000 };
  });
  return { time: Date.now(), venues, rows: compare(quotes) };
}
