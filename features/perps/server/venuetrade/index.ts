/**
 * One door to every venue we trade on. Phoenix orders are placed by the terminal itself (order book, one-click
 * signing); it is listed here so the picker shows all venues, and the client hands a Phoenix choice to the
 * terminal. Jupiter Perps and GMX-Solana orders are built here for the trader's wallet to sign.
 */
import "server-only";
import { canon } from "@/features/perps/model/venues";
import { minOrderBaseFor } from "@/features/perps/model/ticketsize";
import { isAddress, refuseOpen, TRADE_VENUES, type Built, type CloseRequest, type OpenRequest, type TradeMarket, type TradeVenue, type VenueOrder, type VenuePosition } from "@/features/perps/model/venuetrade";
import { live } from "../live";
import { ROLE, WEB_URL } from "../../../../lib/server/role";
import { gmxCancelOrder, gmxClose, gmxMarkets, gmxOpen, gmxOrders, gmxPositions } from "./gmx";
import { jupClose, jupDepths, jupMarkets, jupOpen, jupPositions } from "./jupiter";
import { fetchKaminoMarketReserves, obligationPositions, readObligations } from "@/features/earn/server/lend/kamino";
import { KAMINO_ATOMIC_MARKETS, canonicalAtomicPerpSymbol } from "@/features/earn/model/flashmultiply";
import { readExternalAtomicLendPositions } from "@/features/earn/server/multipool";
import { USDC } from "@/features/wallet/model/pnl";

/** Detects active 1-TX low-leverage spot-backed positions across Kamino (Main/Altcoins/xStocks), Jupiter Lend, and Save and presents them as seamless perpetual positions. */
async function atomicSpotPositions(wallet: string): Promise<VenuePosition[]> {
  const [perMarket, extPositions] = await Promise.all([
    Promise.allSettled(
      KAMINO_ATOMIC_MARKETS.map(async (cfg) => {
        const [reserves, obligations] = await Promise.all([
          fetchKaminoMarketReserves(cfg.id, 25_000),
          readObligations(wallet, cfg.id),
        ]);
        return { reserves, obligations };
      }),
    ),
    readExternalAtomicLendPositions(wallet).catch(() => [] as VenuePosition[]),
  ]);

  const out: VenuePosition[] = [...extPositions];
  for (const item of perMarket) {
    if (item.status !== "fulfilled") continue;
    const { reserves, obligations } = item.value;
    if (!obligations.length) continue;
    const acct = obligationPositions(obligations, reserves);
    if (!(acct.suppliedUsd >= 0.5 && acct.borrowedUsd >= 0.25)) continue;
    const supplied = acct.positions.filter((p) => p.side === "supplied" && p.usd >= 0.25);
    const borrowed = acct.positions.filter((p) => p.side === "borrowed" && p.usd >= 0.25);
    if (!supplied.length || !borrowed.length) continue;

    const usdcSup = supplied.find((p) => p.symbol === "USDC");
    const usdcBor = borrowed.find((p) => p.symbol === "USDC");
    const resById = new Map(reserves.map((r) => [r.id, r]));

    // Long: volatile collateral + USDC debt
    if (usdcBor) {
      for (const sup of supplied) {
        if (sup.symbol === "USDC") continue;
        const res = resById.get(sup.id);
        if (!res || res.mint === USDC || !(res.unitPriceUsd && res.unitPriceUsd > 0)) continue;
        const sym = canon(canonicalAtomicPerpSymbol(sup.symbol));
        const equity = Math.max(0.01, sup.usd - usdcBor.usd);
        const lev = Math.max(1, sup.usd / equity);
        if (lev < 1.05) continue;
        const liqLtv = Math.min(0.92, Math.max(0.65, (res.maxLtv || 0.74) + 0.06));
        const liq = res.unitPriceUsd * (usdcBor.usd / (sup.usd * liqLtv));
        const carryYear = (sup.apy ?? 0) * (sup.usd / equity) - (usdcBor.apy ?? 0) * (usdcBor.usd / equity);
        out.push({
          venue: "jupiter",
          id: `atomic:${sup.id}:${usdcBor.id}`,
          market: sup.id,
          symbol: sym,
          side: "long",
          sizeUsd: sup.usd,
          collateralUsd: equity,
          collateralToken: "USDC",
          entry: null,
          mark: res.unitPriceUsd,
          liq,
          pnlUsd: null,
          leverage: lev,
          carryYear,
          atomic: { collReserveId: sup.id, debtReserveId: usdcBor.id },
        });
      }
    }

    // Short: USDC collateral + volatile debt
    if (usdcSup) {
      for (const bor of borrowed) {
        if (bor.symbol === "USDC") continue;
        const res = resById.get(bor.id);
        if (!res || res.mint === USDC || !(res.unitPriceUsd && res.unitPriceUsd > 0)) continue;
        const sym = canon(canonicalAtomicPerpSymbol(bor.symbol));
        const equity = Math.max(0.01, usdcSup.usd - bor.usd);
        const lev = Math.max(1, bor.usd / equity);
        if (lev < 1.05) continue;
        const usdcRes = resById.get(usdcSup.id);
        const liqLtv = Math.min(0.92, Math.max(0.75, (usdcRes?.maxLtv || 0.80) + 0.08));
        const liq = res.unitPriceUsd * ((usdcSup.usd * liqLtv) / bor.usd);
        const carryYear = (usdcSup.apy ?? 0) * (usdcSup.usd / equity) - (bor.apy ?? 0) * (bor.usd / equity);
        out.push({
          venue: "jupiter",
          id: `atomic:${usdcSup.id}:${bor.id}`,
          market: bor.id,
          symbol: sym,
          side: "short",
          sizeUsd: bor.usd,
          collateralUsd: equity,
          collateralToken: "USDC",
          entry: null,
          mark: res.unitPriceUsd,
          liq,
          pnlUsd: null,
          leverage: lev,
          carryYear,
          atomic: { collReserveId: usdcSup.id, debtReserveId: bor.id },
        });
      }
    }
  }
  return out;
}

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
  type M = { symbol: string; mark: number | null; maxLeverage: number; baseLotsDecimals?: number }[];
  let rows: M = [];
  try {
    if (ROLE === "worker") { const r = await fetch(WEB_URL + "/api/live/markets", { cache: "no-store", signal: AbortSignal.timeout(2500) }); rows = r.ok ? ((await r.json()) as { markets?: M }).markets || [] : []; }
    else rows = live().list() as unknown as M;
  } catch { rows = []; }
  return rows.map((m) => {
    const minBase = minOrderBaseFor(m.baseLotsDecimals);
    const maxLev = Math.max(1, m.maxLeverage || 20);
    const minColl = m.mark && m.mark > 0 ? Math.max(0.01, Number(((minBase * m.mark) / maxLev).toFixed(4))) : 0.05;
    return { venue: "phoenix" as const, id: m.symbol, symbol: canon(m.symbol), name: m.symbol, price: m.mark, maxLeverage: m.maxLeverage || null, minCollateralUsd: minColl, pay: ["USDC" as const] };
  });
}
export interface TradeMarketsPayload { time: number; venues: typeof TRADE_VENUES; markets: TradeMarket[]; down: TradeVenue[] }
export async function tradeMarkets(): Promise<TradeMarketsPayload> {
  const [jup, jupD, gmx, phoenix] = await Promise.all([
    within("jupiter", jupMarkets(), 6000, [] as TradeMarket[]),
    within("jupiter-depth", jupDepths(), 6000, [] as Awaited<ReturnType<typeof jupDepths>>),
    within("gmx", gmxMarkets(), 12_000, [] as Awaited<ReturnType<typeof gmxMarkets>>),
    phoenixMarkets(),
  ]);
  const jupDepthById = new Map(jupD.map((d) => [d.mint, d]));
  const down: TradeVenue[] = [];
  if (!jup.some((m) => m.price != null)) down.push("jupiter");
  if (!gmx.length) down.push("gmx");
  return {
    time: Date.now(),
    venues: TRADE_VENUES,
    markets: [
      ...phoenix,
      ...jup.filter((m) => m.price != null).map((m) => {
        const d = jupDepthById.get(m.id);
        return d ? { ...m, longAvailableUsd: d.longAvailableUsd, shortAvailableUsd: d.shortAvailableUsd } : m;
      }),
      ...gmx.map((m) => ({
        venue: m.venue, id: m.id, symbol: canon(m.symbol), name: m.name, price: m.price,
        maxLeverage: m.maxLeverage, minCollateralUsd: m.minCollateralUsd, pay: m.pay,
        chartMint: m.chartMint ?? null, fundingYear: m.fundingYear ?? null, oiUsd: m.oiUsd ?? null,
        longAvailableUsd: m.longAvailableUsd, shortAvailableUsd: m.shortAvailableUsd,
      })),
    ],
    down,
  };
}

export async function openOn(r: OpenRequest): Promise<Built> {
  if (r.venue !== "jupiter" && r.venue !== "gmx") throw new Error("Phoenix orders are placed from the terminal.");
  const list = r.venue === "jupiter" ? await jupMarkets() : await gmxMarkets();
  const m = list.find((x) => x.id === r.market) || null;
  const sol = r.pay === "SOL" ? (list.find((x) => x.symbol === "SOL")?.price ?? (await jupMarkets().catch(() => [])).find((x) => x.symbol === "SOL")?.price ?? null) : 1;
  const collateralUsd = sol != null ? r.amount * sol : null;
  const bad = refuseOpen(r, m, collateralUsd);
  if (bad) throw new Error(bad);
  if (m && collateralUsd != null && collateralUsd > 0) {
    const notionalUsd = collateralUsd * r.leverage;
    let availUsd: number | null = null;
    if (r.venue === "gmx") {
      const gm = m as Awaited<ReturnType<typeof gmxMarkets>>[number];
      availUsd = r.side === "long" ? gm.longAvailableUsd : gm.shortAvailableUsd;
    } else if (r.venue === "jupiter") {
      const jd = (await jupDepths().catch(() => [])).find((x) => x.mint === r.market);
      if (jd) availUsd = r.side === "long" ? jd.longAvailableUsd : jd.shortAvailableUsd;
    }
    if (availUsd != null && Number.isFinite(availUsd)) {
      const maxTake = Math.max(0, availUsd * 0.92);
      if (notionalUsd > maxTake + 0.01) {
        const label = r.venue === "gmx" ? "GMX" : "Jupiter";
        throw new Error(
          maxTake < 1
            ? `${m.symbol} on ${label} has no ${r.side} liquidity available right now.`
            : `${m.symbol} on ${label} can take up to $${Math.floor(maxTake).toLocaleString("en-US")} ${r.side} right now (order is $${Math.round(notionalUsd).toLocaleString("en-US")}).`,
        );
      }
    }
  }
  return r.venue === "jupiter" ? jupOpen(r) : gmxOpen(r);
}
export async function closeOn(r: CloseRequest): Promise<Built> {
  if (!isAddress(r.wallet) || !isAddress(r.position)) throw new Error("Wallet and position are required.");
  if (!(r.slippageBps >= 1 && r.slippageBps <= 1000)) throw new Error("Slippage must be between 0.01% and 10%.");
  if (r.venue === "jupiter") return jupClose(r);
  if (r.venue === "gmx") return gmxClose(r);
  throw new Error("Phoenix positions are closed from the terminal.");
}
export async function cancelOrderOn(venue: TradeVenue, orderId: string, wallet: string): Promise<{ tx: string; submit: "send" }> {
  if (!isAddress(wallet) || !isAddress(orderId)) throw new Error("Wallet and order address are required.");
  if (venue === "gmx") return gmxCancelOrder(wallet, orderId);
  throw new Error("Only GMX resting orders are cancelled through this route.");
}
const posKept = new Map<string, { at: number; p: Promise<{ positions: VenuePosition[]; orders: VenueOrder[]; failed: TradeVenue[] }> }>();
/** A wallet's positions and resting orders on the other venues. Askers within a few seconds share one read. */
export function positionsOf(wallet: string, fresh = false): Promise<{ positions: VenuePosition[]; orders: VenueOrder[]; failed: TradeVenue[] }> {
  const now = Date.now(), k = posKept.get(wallet);
  if (k && now - k.at < (fresh ? 1500 : 6000)) return k.p;
  if (posKept.size > 2000) for (const [key, v] of posKept) if (now - v.at > 30_000) posKept.delete(key);
  const p = readPositions(wallet);
  posKept.set(wallet, { at: now, p });
  return p;
}
async function readPositions(wallet: string): Promise<{ positions: VenuePosition[]; orders: VenueOrder[]; failed: TradeVenue[] }> {
  const failed: TradeVenue[] = [];
  const [jup, gmx, orders, atomic] = await Promise.all([
    jupPositions(wallet).catch((e) => { note("jupiter positions", e); failed.push("jupiter"); return [] as VenuePosition[]; }),
    gmxPositions(wallet).catch((e) => { note("gmx positions", e); failed.push("gmx"); return [] as VenuePosition[]; }),
    gmxOrders(wallet).catch((e) => { note("gmx orders", e); return [] as VenueOrder[]; }),
    atomicSpotPositions(wallet).catch(() => [] as VenuePosition[]),
  ]);
  // the same names the market list uses, so a position finds its market
  return {
    positions: [...jup, ...gmx, ...atomic].map((p) => ({ ...p, symbol: canon(p.symbol) })).sort((a, b) => b.sizeUsd - a.sizeUsd),
    orders: orders.map((o) => ({ ...o, symbol: canon(o.symbol) })).sort((a, b) => b.sizeUsd - a.sizeUsd),
    failed,
  };
}
