/**
 * One door to every venue we trade on. Phoenix orders are placed by the terminal itself (order book, one-click
 * signing); it is listed here so the picker shows all venues, and the client hands a Phoenix choice to the
 * terminal. Jupiter Perps and GMX-Solana orders are built here for the trader's wallet to sign.
 */
import "server-only";
import { canon } from "@/features/perps/model/venues";
import { isAddress, refuseOpen, TRADE_VENUES, type Built, type CloseRequest, type OpenRequest, type TradeMarket, type TradeVenue, type VenuePosition } from "@/features/perps/model/venuetrade";
import { live } from "../live";
import { ROLE, WEB_URL } from "../../../../lib/server/role";
import { gmxClose, gmxMarkets, gmxOpen, gmxPositions } from "./gmx";
import { jupClose, jupMarkets, jupOpen, jupPositions } from "./jupiter";

const said = new Map<string, number>();
/** A venue that fails is left out of the answer and named in the log, at most once a minute. */
function note(venue: string, e: unknown) {
  if (Date.now() - (said.get(venue) || 0) < 60_000) return;
  said.set(venue, Date.now());
  console.warn("[venues] " + venue + ": " + String((e as Error)?.message ?? e).slice(0, 300));
}
const within = <T>(venue: string, p: Promise<T>, ms: number, fallback: T): Promise<T> => Promise.race([p.catch((e) => { note(venue, e); return fallback; }), new Promise<T>((ok) => setTimeout(() => ok(fallback), ms))]);

/** Our own markets: held by the web process; the worker asks it over loopback. */
async function phoenixMarkets(): Promise<TradeMarket[]> {
  type M = { symbol: string; mark: number | null; maxLeverage: number }[];
  let rows: M = [];
  try {
    if (ROLE === "worker") { const r = await fetch(WEB_URL + "/api/live/markets", { cache: "no-store", signal: AbortSignal.timeout(2500) }); rows = r.ok ? ((await r.json()) as { markets?: M }).markets || [] : []; }
    else rows = live().list() as unknown as M;
  } catch { rows = []; }
  return rows.map((m) => ({ venue: "phoenix" as const, id: m.symbol, symbol: canon(m.symbol), name: m.symbol, price: m.mark, maxLeverage: m.maxLeverage || null, minCollateralUsd: 1, pay: ["USDC" as const] }));
}
export interface TradeMarketsPayload { time: number; venues: typeof TRADE_VENUES; markets: TradeMarket[]; down: TradeVenue[] }
export async function tradeMarkets(): Promise<TradeMarketsPayload> {
  const [jup, gmx, phoenix] = await Promise.all([within("jupiter", jupMarkets(), 6000, [] as TradeMarket[]), within("gmx", gmxMarkets() as Promise<TradeMarket[]>, 12_000, [] as TradeMarket[]), phoenixMarkets()]);
  const down: TradeVenue[] = [];
  if (!jup.some((m) => m.price != null)) down.push("jupiter");
  if (!gmx.length) down.push("gmx");
  return { time: Date.now(), venues: TRADE_VENUES, markets: [...phoenix, ...jup.filter((m) => m.price != null), ...gmx.map((m) => ({ venue: m.venue, id: m.id, symbol: canon(m.symbol), name: m.name, price: m.price, maxLeverage: m.maxLeverage, minCollateralUsd: m.minCollateralUsd, pay: m.pay, chartMint: m.chartMint ?? null, fundingYear: m.fundingYear ?? null, oiUsd: m.oiUsd ?? null }))], down };
}

export async function openOn(r: OpenRequest): Promise<Built> {
  if (r.venue !== "jupiter" && r.venue !== "gmx") throw new Error("Phoenix orders are placed from the terminal.");
  const list = r.venue === "jupiter" ? await jupMarkets() : await gmxMarkets();
  const m = list.find((x) => x.id === r.market) || null;
  const sol = r.pay === "SOL" ? (list.find((x) => x.symbol === "SOL")?.price ?? (await jupMarkets().catch(() => [])).find((x) => x.symbol === "SOL")?.price ?? null) : 1;
  const bad = refuseOpen(r, m, sol != null ? r.amount * sol : null);
  if (bad) throw new Error(bad);
  return r.venue === "jupiter" ? jupOpen(r) : gmxOpen(r);
}
export async function closeOn(r: CloseRequest): Promise<Built> {
  if (!isAddress(r.wallet) || !isAddress(r.position)) throw new Error("Wallet and position are required.");
  if (!(r.slippageBps >= 1 && r.slippageBps <= 1000)) throw new Error("Slippage must be between 0.01% and 10%.");
  if (r.venue === "jupiter") return jupClose(r);
  if (r.venue === "gmx") return gmxClose(r);
  throw new Error("Phoenix positions are closed from the terminal.");
}
const posKept = new Map<string, { at: number; p: Promise<{ positions: VenuePosition[]; failed: TradeVenue[] }> }>();
/** A wallet's positions on the other venues. Askers within a few seconds share one read (GMX's is a scan of its program). */
export function positionsOf(wallet: string, fresh = false): Promise<{ positions: VenuePosition[]; failed: TradeVenue[] }> {
  const now = Date.now(), k = posKept.get(wallet);
  if (k && now - k.at < (fresh ? 1500 : 6000)) return k.p;
  if (posKept.size > 2000) for (const [key, v] of posKept) if (now - v.at > 30_000) posKept.delete(key);
  const p = readPositions(wallet);
  posKept.set(wallet, { at: now, p });
  return p;
}
async function readPositions(wallet: string): Promise<{ positions: VenuePosition[]; failed: TradeVenue[] }> {
  const failed: TradeVenue[] = [];
  const [jup, gmx] = await Promise.all([
    jupPositions(wallet).catch((e) => { note("jupiter positions", e); failed.push("jupiter"); return [] as VenuePosition[]; }),
    gmxPositions(wallet).catch((e) => { note("gmx positions", e); failed.push("gmx"); return [] as VenuePosition[]; }),
  ]);
  // the same names the market list uses, so a position finds its market
  return { positions: [...jup, ...gmx].map((p) => ({ ...p, symbol: canon(p.symbol) })).sort((a, b) => b.sizeUsd - a.sizeUsd), failed };
}
