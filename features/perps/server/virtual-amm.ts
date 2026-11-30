/**
 * Server-side Virtual Prop-AMM Multi-Venue Perp Router.
 *
 * Orchestrates live liquidity snapshots across Phoenix Perps (400-level L2 CLOB), Jupiter Perps (JLP pool-info),
 * and GMX-Solana (gmsol-sdk WASM MarketStatus), computes optimal zero-inventory splits via `solveVirtualAmm`,
 * builds parallel unsigned transactions on a single shared fresh blockhash, simulates every leg on the local
 * Agave node, and enforces the 8-point `auditVirtualAmmBundle` security gate before returning bytes to the wallet.
 */
import "server-only";
import {
  AddressLookupTableAccount,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { canon, unitScaleOf } from "@/features/perps/model/venues";
import { parseAccount } from "@/features/perps/model/account";
import { minOrderBaseFor } from "@/features/perps/model/ticketsize";
import { isAddress, worstPrice, type Built, type Side, type TradeVenue } from "@/features/perps/model/venuetrade";
import {
  auditVirtualAmmBundle,
  buildUnifiedDepthLadder,
  solveVirtualAmm,
  type AuditLegInput,
  type BundleAuditResult,
  type GmxDepthInput,
  type JupiterDepthInput,
  type PhoenixDepthInput,
  type UnifiedDepthBucket,
  type VenueDepthInput,
  type VirtualAmmQuote,
} from "@/features/perps/model/virtual-amm";
import { planMetaClose, type MetaLeg, type MetaPosition } from "@/features/perps/model/metaposition";
import { live } from "./live";
import { ROLE, WEB_URL } from "../../../lib/server/role";
import { getMultiple, rpc } from "../../../lib/server/rpc";
import { JITO_TIP_ACCOUNTS } from "./tips";
import { jupDepths, jupOpen, jupClose, type JupDepthRow } from "./venuetrade/jupiter";
import { gmxDepths, gmxOpen, gmxClose, type GmxRow } from "./venuetrade/gmx";
import { VENUE_FEE_BPS } from "./venuetrade/fee";
import { PHOENIX_BUILDER_BPS } from "./phoenixbuilder";
import { listMultiPoolAtomicMarkets } from "@/features/earn/server/multipool";
import { isSponsorReady, isSponsorUntouched, sponsorBudget, sponsorKeypair } from "@/lib/server/sponsor";

const RELAY_URL = (process.env.RELAY_URL || "http://127.0.0.1:" + (process.env.RELAY_PORT || "8791")).replace(/\/$/, "");
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BUNDLE_JITO_TIP_LAMPORTS = 100_000; // 0.0001 SOL default bundle tip (strictly <= 0.005 SOL audit cap)

interface PhxMarketMeta {
  symbol: string;
  mark: number | null;
  maxLeverage: number;
  baseLotsDecimals?: number;
  isolatedOnly?: boolean;
  funding: number | null;
  fundingInterval: number;
  takerFee?: number;
  makerFee?: number;
  takerFeeBps?: number;
}

interface PhxBookSnap {
  bids: [number, number][];
  asks: [number, number][];
  mid: number | null;
}

const depthCache = new Map<string, { at: number; venues: VenueDepthInput[]; solUsd: number; phxSymbol: string | null; phxIsolatedOnly: boolean }>();
const MAJOR_SPOT_CAP_SYMBOLS = new Set(["SOL", "BTC", "ETH", "CBBTC", "WBTC", "JITOSOL", "JUPSOL"]);
let atomicMarketsCache: { at: number; rows: Awaited<ReturnType<typeof listMultiPoolAtomicMarkets>> } | null = null;
let atomicMarketsInflight: Promise<Awaited<ReturnType<typeof listMultiPoolAtomicMarkets>>> | null = null;
async function readAtomicSpotCaps(sym: string): Promise<{ longUsd: number; shortUsd: number } | null> {
  const now = Date.now();
  let rows = atomicMarketsCache && now - atomicMarketsCache.at < 60_000 ? atomicMarketsCache.rows : null;
  if (!rows) {
    if (!atomicMarketsInflight) {
      atomicMarketsInflight = listMultiPoolAtomicMarkets()
        .then((r) => { atomicMarketsCache = { at: Date.now(), rows: r }; return r; })
        .catch(() => atomicMarketsCache?.rows ?? [])
        .finally(() => { atomicMarketsInflight = null; });
    }
    // Never stall live book depth on slow upstream lending APIs; return cached/empty within 250ms and warm in background.
    rows = await Promise.race([
      atomicMarketsInflight,
      new Promise<Awaited<ReturnType<typeof listMultiPoolAtomicMarkets>>>((resolve) => setTimeout(() => resolve(atomicMarketsCache?.rows ?? []), 250)),
    ]);
  }
  const matched = rows.filter((m) => canon(m.perpSymbol) === sym || canon(m.symbol) === sym);
  if (!matched.length) return null;
  const spotCap = MAJOR_SPOT_CAP_SYMBOLS.has(sym) ? 2_500_000 : 400_000;
  let rawLong = 0, rawShort = 0;
  for (const m of matched) {
    for (const pool of m.pools) {
      if (pool.canLong) rawLong += Math.max(0, pool.availUsdcUsd || 0);
      if (pool.canShort) rawShort += Math.max(0, pool.availBorrowUsd || 0);
    }
  }
  const longUsd = Math.min(rawLong * 0.5, spotCap);
  const shortUsd = Math.min(rawShort * 0.5, spotCap);
  return longUsd > 1000 || shortUsd > 1000 ? { longUsd, shortUsd } : null;
}
let phxListCache: { at: number; list: PhxMarketMeta[] } | null = null;

async function readPhoenixMarkets(): Promise<PhxMarketMeta[]> {
  if (phxListCache && Date.now() - phxListCache.at < 3000) return phxListCache.list;
  let list: PhxMarketMeta[] = [];
  try {
    if (ROLE !== "worker") list = live().list() as unknown as PhxMarketMeta[];
    if (!list.length) {
      const r = await fetch(WEB_URL + "/api/live/markets", { cache: "no-store", signal: AbortSignal.timeout(2000) });
      if (r.ok) {
        const j = (await r.json()) as { markets?: PhxMarketMeta[] };
        list = Array.isArray(j.markets) ? j.markets : [];
      }
    }
  } catch { list = []; }
  if (list.length) phxListCache = { at: Date.now(), list };
  return list;
}

async function readPhoenixBook(symbol: string): Promise<PhxBookSnap | null> {
  try {
    if (ROLE !== "worker") {
      const local = live().books.get(symbol);
      if (local) return local;
    }
    const r = await fetch(WEB_URL + "/api/live/book?symbol=" + encodeURIComponent(symbol), { cache: "no-store", signal: AbortSignal.timeout(2000) });
    if (!r.ok) return null;
    const j = (await r.json()) as { book?: PhxBookSnap | null };
    return j.book ?? null;
  } catch {
    return null;
  }
}

async function readPhoenixAccountState(wallet: string, isolatedOnly = false): Promise<{ exists: boolean | null; freeUsd: number | null }> {
  try {
    const [r, markets] = await Promise.all([
      fetch(WEB_URL + "/api/live/account?authority=" + encodeURIComponent(wallet), {
        cache: "no-store",
        signal: AbortSignal.timeout(2500),
      }),
      readPhoenixMarkets(),
    ]);
    if (!r.ok) return { exists: null, freeUsd: null };
    const j = await r.json();
    const exists = typeof j?.exists === "boolean" ? j.exists : null;
    const parsed = parseAccount(j, markets as never);
    if (parsed.available == null || !Number.isFinite(parsed.available)) return { exists, freeUsd: null };
    // Isolated subaccounts receive USDC via buildTransferCollateral from subaccount 0 (cannot transfer posted SOL),
    // whereas cross orders on subaccount 0 size against total available cross margin (USDC + counted SOL/LST).
    const free = isolatedOnly ? Math.min(parsed.available, parsed.usdc ?? 0) : parsed.available;
    return { exists, freeUsd: Math.max(0, free) };
  } catch {
    return { exists: null, freeUsd: null };
  }
}

/**
 * Loads normalized, live 3-venue depth curves for `symbol` (2s cache -> <2ms warm quotes).
 */
export async function loadVenueDepths(rawSymbol: string): Promise<{
  symbol: string;
  venues: VenueDepthInput[];
  solUsd: number;
  phxSymbol: string | null;
  phxIsolatedOnly: boolean;
}> {
  const sym = canon(rawSymbol);
  const hit = depthCache.get(sym);
  if (hit && Date.now() - hit.at < 2000) {
    return { symbol: sym, venues: hit.venues, solUsd: hit.solUsd, phxSymbol: hit.phxSymbol, phxIsolatedOnly: hit.phxIsolatedOnly };
  }

  const [phxList, jupList, gmxList] = await Promise.all([
    readPhoenixMarkets(),
    jupDepths().catch(() => [] as JupDepthRow[]),
    gmxDepths().catch(() => [] as GmxRow[]),
  ]);

  const solUsd =
    jupList.find((m) => m.symbol === "SOL")?.price ??
    phxList.find((m) => canon(m.symbol) === "SOL")?.mark ??
    gmxList.find((m) => canon(m.symbol) === "SOL")?.price ??
    100;

  const phxMeta = phxList.find((m) => canon(m.symbol) === sym) || null;
  const jupMeta = jupList.find((m) => canon(m.symbol) === sym) || null;
  const gmxMeta = gmxList.find((m) => canon(m.symbol) === sym) || null;

  const venues: VenueDepthInput[] = [];

  if (phxMeta && phxMeta.mark && phxMeta.mark > 0) {
    const book = await readPhoenixBook(phxMeta.symbol);
    if (book && (book.bids.length || book.asks.length)) {
      const scale = unitScaleOf(phxMeta.symbol);
      const normMark = phxMeta.mark / scale;
      const maxLev = phxMeta.maxLeverage || 20;
      const minBaseRaw = minOrderBaseFor(phxMeta.baseLotsDecimals);
      const minNotionalUsd = minBaseRaw * phxMeta.mark;
      const minCollateralUsd = Math.max(0.01, minNotionalUsd / maxLev);
      const takerFeeBps = phxMeta.takerFeeBps ?? (phxMeta.takerFee != null ? phxMeta.takerFee * 10_000 : 5);
      const makerFeeBps = phxMeta.makerFee != null ? phxMeta.makerFee * 10_000 : 0.5;
      const fundingYear =
        phxMeta.funding != null
          ? (phxMeta.funding / 100) * (3600 / (phxMeta.fundingInterval || 3600)) * 8760
          : 0;
      const phxCurve: PhoenixDepthInput = {
        venue: "phoenix",
        marketId: phxMeta.symbol,
        mark: normMark,
        maxLeverage: maxLev,
        minCollateralUsd,
        minNotionalUsd,
        takerFeeBps,
        makerFeeBps,
        platformFeeBps: PHOENIX_BUILDER_BPS,
        fundingYear,
        bids: scale === 1 ? book.bids : book.bids.map(([p, q]) => [p / scale, q * scale]),
        asks: scale === 1 ? book.asks : book.asks.map(([p, q]) => [p / scale, q * scale]),
        fixedGasUsd: 0.00002 * solUsd,
      };
      venues.push(phxCurve);
    }
  }

  if (jupMeta && jupMeta.price > 0) {
    const jupCurve: JupiterDepthInput = {
      venue: "jupiter",
      marketId: jupMeta.mint,
      mark: jupMeta.price,
      maxLeverage: jupMeta.maxLeverage,
      minCollateralUsd: jupMeta.minCollateralUsd,
      openFeeBps: jupMeta.openFeeBps,
      platformFeeBps: VENUE_FEE_BPS,
      maxPriceImpactBps: jupMeta.maxPriceImpactBps,
      longAvailableUsd: jupMeta.longAvailableUsd,
      shortAvailableUsd: jupMeta.shortAvailableUsd,
      longUtilizationPct: jupMeta.longUtilizationPct,
      shortUtilizationPct: jupMeta.shortUtilizationPct,
      borrowYearLong: jupMeta.borrowYearLong,
      borrowYearShort: jupMeta.borrowYearShort,
      fixedGasUsd: 0.00005 * solUsd,
    };
    venues.push(jupCurve);
  }

  if (gmxMeta && gmxMeta.price && gmxMeta.price > 0) {
    const scale = unitScaleOf(gmxMeta.symbol);
    const gmxCurve: GmxDepthInput = {
      venue: "gmx",
      marketId: gmxMeta.id,
      mark: gmxMeta.price / scale,
      maxLeverage: gmxMeta.maxLeverage || 20,
      minCollateralUsd: gmxMeta.minCollateralUsd,
      platformFeeBps: VENUE_FEE_BPS,
      longAvailableUsd: gmxMeta.longAvailableUsd,
      shortAvailableUsd: gmxMeta.shortAvailableUsd,
      oiLongUsd: gmxMeta.oiLongUsd,
      oiShortUsd: gmxMeta.oiShortUsd,
      poolLongUsd: gmxMeta.poolLongUsd,
      poolShortUsd: gmxMeta.poolShortUsd,
      fundingYearLong: gmxMeta.fundingYearLong,
      fundingYearShort: gmxMeta.fundingYearShort,
      borrowYearLong: gmxMeta.borrowYearLong,
      borrowYearShort: gmxMeta.borrowYearShort,
      fixedGasUsd: 0.00035 * solUsd, // 300k keeper lamports + base tx fee
    };
    venues.push(gmxCurve);
  }

  if (depthCache.size > 200) {
    const now = Date.now();
    for (const [k, v] of depthCache) if (now - v.at > 15_000) depthCache.delete(k);
  }
  const phxIsolatedOnly = Boolean(phxMeta?.isolatedOnly);
  depthCache.set(sym, { at: Date.now(), venues, solUsd, phxSymbol: phxMeta?.symbol ?? null, phxIsolatedOnly });
  return { symbol: sym, venues, solUsd, phxSymbol: phxMeta?.symbol ?? null, phxIsolatedOnly };
}

export interface PoolDepthCurve {
  longAvailableUsd: number;
  shortAvailableUsd: number;
  impactScaleBps: number;
  minOffsetBps: number;
}

export interface UnifiedDepthResponse {
  symbol: string;
  at: number;
  mid: number;
  venues: TradeVenue[];
  perVenueAvailableLongUsd: Partial<Record<TradeVenue, number>>;
  perVenueAvailableShortUsd: Partial<Record<TradeVenue, number>>;
  poolOverlay?: {
    longUsd: number;
    shortUsd: number;
    sources: number;
    curves: PoolDepthCurve[];
  };
  bids: UnifiedDepthBucket[];
  asks: UnifiedDepthBucket[];
}

export async function getUnifiedDepth(rawSymbol: string): Promise<UnifiedDepthResponse> {
  const [{ symbol, venues }, atomicSpot] = await Promise.all([
    loadVenueDepths(rawSymbol),
    readAtomicSpotCaps(canon(rawSymbol)),
  ]);
  const ladder = buildUnifiedDepthLadder(venues);
  const perVenueAvailableLongUsd: Partial<Record<TradeVenue, number>> = {};
  const perVenueAvailableShortUsd: Partial<Record<TradeVenue, number>> = {};
  const curves: PoolDepthCurve[] = [];
  for (const v of venues) {
    if (v.venue === "phoenix") {
      perVenueAvailableLongUsd.phoenix = v.asks.reduce((s, [p, q]) => s + p * q, 0);
      perVenueAvailableShortUsd.phoenix = v.bids.reduce((s, [p, q]) => s + p * q, 0);
    } else {
      const longCap = Math.max(0, v.longAvailableUsd * 0.92);
      const shortCap = Math.max(0, v.shortAvailableUsd * 0.92);
      perVenueAvailableLongUsd[v.venue] = longCap;
      perVenueAvailableShortUsd[v.venue] = shortCap;
      if (longCap > 1000 || shortCap > 1000) {
        curves.push({
          longAvailableUsd: longCap,
          shortAvailableUsd: shortCap,
          impactScaleBps: v.venue === "jupiter" ? Math.max(25, v.maxPriceImpactBps || 65) : 85,
          minOffsetBps: v.venue === "jupiter" ? 1.5 : 2.0,
        });
      }
    }
  }
  if (atomicSpot && (atomicSpot.longUsd > 1000 || atomicSpot.shortUsd > 1000)) {
    curves.push({
      longAvailableUsd: atomicSpot.longUsd,
      shortAvailableUsd: atomicSpot.shortUsd,
      impactScaleBps: 55,
      minOffsetBps: 2.5,
    });
  }
  const poolLongUsd = curves.reduce((s, c) => s + c.longAvailableUsd, 0);
  const poolShortUsd = curves.reduce((s, c) => s + c.shortAvailableUsd, 0);
  return {
    symbol,
    at: Date.now(),
    mid: ladder.mid,
    venues: venues.map((v) => v.venue),
    perVenueAvailableLongUsd,
    perVenueAvailableShortUsd,
    poolOverlay: {
      longUsd: poolLongUsd,
      shortUsd: poolShortUsd,
      sources: curves.length,
      curves,
    },
    bids: ladder.bids,
    asks: ladder.asks,
  };
}

interface LiveSpotLendCap {
  symbol: string;
  protocol: string;
  availableUsd: number;
  maxLeverage: number;
}

async function readAtomicSpotMarket(sym: string, side: Side): Promise<LiveSpotLendCap | null> {
  const now = Date.now();
  let rows = atomicMarketsCache && now - atomicMarketsCache.at < 60_000 ? atomicMarketsCache.rows : null;
  if (!rows) {
    if (!atomicMarketsInflight) {
      atomicMarketsInflight = listMultiPoolAtomicMarkets()
        .then((r) => { atomicMarketsCache = { at: Date.now(), rows: r }; return r; })
        .catch(() => atomicMarketsCache?.rows ?? [])
        .finally(() => { atomicMarketsInflight = null; });
    }
    rows = await Promise.race([
      atomicMarketsInflight,
      new Promise<Awaited<ReturnType<typeof listMultiPoolAtomicMarkets>>>((resolve) => setTimeout(() => resolve(atomicMarketsCache?.rows ?? []), 350)),
    ]);
  }
  const matched = rows.filter((m) => canon(m.perpSymbol) === sym || canon(m.symbol) === sym);
  if (!matched.length) return null;
  const spotCap = MAJOR_SPOT_CAP_SYMBOLS.has(sym) ? 2_500_000 : 400_000;
  let best: LiveSpotLendCap | null = null;
  for (const m of matched) {
    for (const pool of m.pools) {
      const okSide = side === "long" ? pool.canLong : pool.canShort;
      if (!okSide) continue;
      const rawAvail = side === "long" ? (pool.availUsdcUsd || 0) : (pool.availBorrowUsd || 0);
      const availUsd = Math.min(Math.max(0, rawAvail) * 0.5, spotCap);
      const maxLev = side === "long" ? (pool.maxLongLeverage || 0) : (pool.maxShortLeverage || 0);
      if (availUsd < 50 || maxLev < 1.1) continue;
      if (!best || availUsd > best.availableUsd) {
        best = { symbol: m.symbol, protocol: pool.venue, availableUsd: availUsd, maxLeverage: maxLev };
      }
    }
  }
  return best;
}

export interface HybridSpotLendLeg {
  symbol: string;
  protocol: string;
  side: Side;
  sizeUsd: number;
  leverage: number;
  collateralUsd: number;
  availableUsd: number;
}

export interface VirtualAmmQuoteResponse extends VirtualAmmQuote {
  at: number;
  /** True when user's requested leverage & size qualify for live 1-TX Spot Prop-AMM + Multi-Pool Lending */
  atomic1TxEligible: boolean;
  /** Live spot+lending remainder leg when perp venues alone cannot absorb the full order size */
  hybridSpotLeg?: HybridSpotLendLeg | null;
  /** Blended effective leverage across perp legs + spot+lending remainder */
  blendedLeverage?: number;
}

export async function quoteVirtualAmm(params: {
  symbol: string;
  side: Side;
  sizeUsd: number;
  leverage: number;
  orderType?: "market" | "limit";
  limitPrice?: number;
  holdHours?: number;
  allowedVenues?: TradeVenue[];
}): Promise<VirtualAmmQuoteResponse> {
  const [{ symbol, venues }, spotCap] = await Promise.all([
    loadVenueDepths(params.symbol),
    params.orderType === "limit" ? Promise.resolve(null) : readAtomicSpotMarket(canon(params.symbol), params.side),
  ]);
  const filtered =
    params.allowedVenues && params.allowedVenues.length
      ? venues.filter((v) => params.allowedVenues!.includes(v.venue))
      : venues;
  const solved = solveVirtualAmm({
    symbol,
    side: params.side,
    sizeUsd: params.sizeUsd,
    leverage: params.leverage,
    orderType: params.orderType,
    limitPrice: params.limitPrice,
    holdHours: params.holdHours ?? 4,
    venues: filtered,
  });
  const atomic1TxEligible = Boolean(
    params.orderType !== "limit" &&
    spotCap &&
    params.leverage <= spotCap.maxLeverage &&
    params.sizeUsd <= spotCap.availableUsd,
  );

  // Hybrid Perp + Spot-Lending Split: when perp venues cannot absorb the full notional, fill perps up to capacity
  // at requested leverage and route the remainder through 1-TX spot+lending (xStocks / Gold / LSTs) at its max safe leverage.
  let hybridSpotLeg: HybridSpotLendLeg | null = null;
  let blendedLeverage: number | undefined;
  let outSolved = solved;
  if (!solved.ok && params.orderType !== "limit" && spotCap && params.sizeUsd > 0) {
    const perpCapUsd = Object.values(solved.perVenueAvailableUsd || {}).reduce((a, b) => a + Math.max(0, b || 0), 0);
    const perpPortion = perpCapUsd >= 10 ? Math.min(params.sizeUsd, Math.floor(perpCapUsd * 0.92)) : 0;
    const spotRemainder = params.sizeUsd - perpPortion;
    if (spotRemainder > 0 && spotRemainder <= spotCap.availableUsd) {
      const perpSub = perpPortion >= 10
        ? solveVirtualAmm({
            symbol,
            side: params.side,
            sizeUsd: perpPortion,
            leverage: params.leverage,
            orderType: "market",
            holdHours: params.holdHours ?? 4,
            venues: filtered,
          })
        : null;
      const actualPerpUsd = perpSub?.ok ? perpSub.sizeUsd : 0;
      const finalSpotUsd = params.sizeUsd - actualPerpUsd;
      if (finalSpotUsd <= spotCap.availableUsd) {
        const spotLev = Math.max(1.1, Math.min(params.leverage, spotCap.maxLeverage));
        const spotColl = finalSpotUsd / spotLev;
        const perpColl = actualPerpUsd / Math.max(1, params.leverage);
        hybridSpotLeg = {
          symbol: spotCap.symbol,
          protocol: spotCap.protocol,
          side: params.side,
          sizeUsd: +finalSpotUsd.toFixed(2),
          leverage: +spotLev.toFixed(2),
          collateralUsd: +spotColl.toFixed(4),
          availableUsd: Math.round(spotCap.availableUsd),
        };
        blendedLeverage = +(params.sizeUsd / Math.max(1e-6, perpColl + spotColl)).toFixed(2);
        if (perpSub?.ok) {
          outSolved = { ...perpSub, sizeUsd: params.sizeUsd, reason: undefined };
        } else {
          outSolved = { ...solved, ok: true, sizeUsd: params.sizeUsd, reason: undefined };
        }
      }
    }
  }

  return {
    ...outSolved,
    at: Date.now(),
    atomic1TxEligible,
    ...(hybridSpotLeg ? { hybridSpotLeg, blendedLeverage } : {}),
  };
}

/**
 * Re-stamps an unsigned legacy or v0 transaction onto a shared blockhash, and optionally appends a Jito tip.
 * Never mutates already-signed transactions (keeper co-signed Jupiter orders).
 */
async function restampUnsignedTx(
  b64: string,
  wallet: string,
  blockhash: string,
  tipLamports = 0,
  sponsorKp: ReturnType<typeof sponsorKeypair> = null,
): Promise<string> {
  const raw = Buffer.from(b64, "base64");
  const tipIx =
    tipLamports > 0
      ? SystemProgram.transfer({
          fromPubkey: new PublicKey(wallet),
          toPubkey: new PublicKey(JITO_TIP_ACCOUNTS[Math.floor(Math.random() * JITO_TIP_ACCOUNTS.length)]),
          lamports: tipLamports,
        })
      : null;

  // Legacy transaction path
  try {
    const tx = Transaction.from(raw);
    if (tx.signatures.some((s) => s.signature && !s.signature.every((b) => b === 0))) return b64;
    tx.recentBlockhash = blockhash;
    if (tipIx) tx.add(tipIx);
    if (sponsorKp && !tipIx && isSponsorUntouched(tx.instructions, sponsorKp.publicKey) && sponsorBudget.canSpend(wallet, 80_000)) {
      tx.feePayer = sponsorKp.publicKey;
      tx.partialSign(sponsorKp);
      sponsorBudget.record(wallet, 80_000);
    }
    const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    if (bytes.length <= 1232) return bytes.toString("base64");
    // Retry without tip if tip overflowed 1232B
    if (tipIx) {
      tx.instructions.pop();
      return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
    }
    return b64;
  } catch { /* v0 transaction */ }

  const vtx = VersionedTransaction.deserialize(raw);
  if (vtx.signatures.some((sig) => !sig.every((b) => b === 0))) return b64;
  const tables = vtx.message.addressTableLookups.map((l) => l.accountKey.toBase58());
  let alts: AddressLookupTableAccount[] = [];
  if (tables.length) {
    const accs = await getMultiple(tables);
    alts = tables
      .map((k, i) => (accs.data[i] ? new AddressLookupTableAccount({ key: new PublicKey(k), state: AddressLookupTableAccount.deserialize(accs.data[i]!) }) : null))
      .filter((a): a is AddressLookupTableAccount => !!a);
  }
  const msg = TransactionMessage.decompile(vtx.message, { addressLookupTableAccounts: alts });
  msg.recentBlockhash = blockhash;
  if (tipIx) msg.instructions.push(tipIx);
  const useSponsor = Boolean(
    sponsorKp && !tipIx && isSponsorUntouched(msg.instructions, sponsorKp.publicKey) && sponsorBudget.canSpend(wallet, 80_000),
  );
  if (useSponsor && sponsorKp) {
    msg.payerKey = sponsorKp.publicKey;
  }
  const nextVtx = new VersionedTransaction(msg.compileToV0Message(alts));
  if (useSponsor && sponsorKp) {
    nextVtx.sign([sponsorKp]);
    sponsorBudget.record(wallet, 80_000);
  }
  const compiled = nextVtx.serialize();
  if (compiled.length <= 1232) return Buffer.from(compiled).toString("base64");
  if (tipIx) {
    msg.instructions.pop();
    return Buffer.from(new VersionedTransaction(msg.compileToV0Message(alts)).serialize()).toString("base64");
  }
  return b64;
}

async function simulateLegOnAgave(b64: string): Promise<{ ok: boolean; err: string | null; unitsConsumed: number }> {
  const res = await rpc<{ value: { err: unknown; logs: string[] | null; unitsConsumed?: number } }>(
    "simulateTransaction",
    [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }],
    8000,
  ).catch(() => null);
  if (!res) return { ok: false, err: "Local node simulation did not respond.", unitsConsumed: 0 };
  if (res.value.err) {
    const logs = res.value.logs || [];
    const joined = logs.join("\n");
    if (/insufficient lamports/i.test(joined)) return { ok: false, err: "Not enough SOL in wallet for gas/rent.", unitsConsumed: res.value.unitsConsumed || 0 };
    if (/insufficient funds/i.test(joined)) return { ok: false, err: "Not enough USDC/collateral in wallet.", unitsConsumed: res.value.unitsConsumed || 0 };
    const msg = [...logs].reverse().find((l) => /Error Message:|Error Code:/.test(l)) || JSON.stringify(res.value.err);
    return { ok: false, err: msg.slice(0, 180), unitsConsumed: res.value.unitsConsumed || 0 };
  }
  return { ok: true, err: null, unitsConsumed: res.value.unitsConsumed || 0 };
}

async function buildPhoenixRelayOrder(params: {
  wallet: string;
  symbol: string;
  side: Side;
  kind?: "market" | "limit";
  price?: number;
  tif?: "gtc" | "ioc" | "post";
  margin?: "cross" | "isolated";
  quantity: number;
  mark: number;
  slippageBps: number;
  subaccount: number;
  reduceOnly: boolean;
  collateralNeededUsd?: number;
  freeCrossMarginUsd?: number | null;
  leverage?: number;
}): Promise<{ tx: string; entryPrice: number; worst: number }> {
  const funding: { asset: string; atoms: string } | undefined =
    !params.reduceOnly && params.collateralNeededUsd && params.collateralNeededUsd > 0
      ? (() => {
          const free = params.freeCrossMarginUsd ?? 0;
          const deficit = Math.max(0, params.collateralNeededUsd * 1.03 - free);
          if (deficit < 0.005) return undefined;
          return { asset: USDC_MINT, atoms: String(Math.ceil(deficit * 1e6)) };
        })()
      : undefined;

  const isLimit = params.kind === "limit" && params.price && params.price > 0;
  const r = await fetch(RELAY_URL + "/tx", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: isLimit ? "limit" : "market",
      authority: params.wallet,
      symbol: params.symbol,
      subaccount: params.subaccount,
      margin: params.margin || "cross",
      side: params.side,
      ...(isLimit ? { price: params.price, tif: params.tif || "gtc" } : {}),
      quantity: params.quantity,
      slippage: params.slippageBps / 10_000,
      mark: params.mark,
      ...(params.leverage ? { leverage: params.leverage } : {}),
      reduceOnly: params.reduceOnly,
      ...(funding ? { funding } : {}),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const j = (await r.json().catch(() => ({}))) as { ok?: boolean; tx?: string; code?: string; message?: string; error?: string };
  if (!r.ok || !j.ok || !j.tx) {
    if (j.code === "account") {
      throw new Error("Open your Margin account first to place this order.");
    }
    throw new Error(j.message || j.error || "Could not prepare order.");
  }
  const worst = isLimit ? params.price! : worstPrice(params.mark, params.side, params.slippageBps, !params.reduceOnly);
  return { tx: j.tx, entryPrice: isLimit ? params.price! : params.mark, worst };
}

export interface BuiltVirtualAmmLeg {
  venue: TradeVenue;
  marketId: string;
  symbol: string;
  side: Side;
  share: number;
  sizeUsd: number;
  collateralUsd: number;
  estEntry: number;
  worstPrice: number | null;
  tx: string;
  submit: "send" | "venue";
  action?: string;
  unitsConsumed: number;
  bytes: number;
  synchronous: boolean;
}

export interface BuiltVirtualAmmResult {
  ok: true;
  quote: VirtualAmmQuoteResponse;
  legs: BuiltVirtualAmmLeg[];
  bundleable: boolean;
  jitoTipLamports: number;
  audit: BundleAuditResult;
  expiresAt: number;
}

/**
 * Builds, simulates, and 8-point-audits a single or multi-leg Virtual Prop-AMM open order.
 * All bundleable legs share a single fresh blockhash for 1-popup batch signing & same-slot Jito landing.
 */
export async function buildVirtualAmmOpen(params: {
  wallet: string;
  symbol: string;
  side: Side;
  sizeUsd: number;
  leverage: number;
  slippageBps: number;
  orderType?: "market" | "limit";
  limitPrice?: number;
  holdHours?: number;
  allowedVenues?: TradeVenue[];
}): Promise<BuiltVirtualAmmResult> {
  if (!isAddress(params.wallet)) throw new Error("Connect a wallet first.");
  const slipBps = Math.max(10, Math.min(500, Math.round(params.slippageBps || 50)));
  const isLimit = params.orderType === "limit" && typeof params.limitPrice === "number" && params.limitPrice > 0;
  const limitPrice = isLimit ? params.limitPrice : undefined;
  const [{ venues, solUsd, phxSymbol, phxIsolatedOnly }, phxAcctState, bhRes] = await Promise.all([
    loadVenueDepths(params.symbol),
    readPhoenixAccountState(params.wallet, false),
    rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 6000),
  ]);
  const hasNonPhoenixVenue = venues.some((v) => v.venue !== "phoenix");
  const baseAllowed = params.allowedVenues;
  let quote = await quoteVirtualAmm({
    symbol: params.symbol,
    side: params.side,
    sizeUsd: params.sizeUsd,
    leverage: params.leverage,
    orderType: isLimit ? "limit" : "market",
    limitPrice,
    holdHours: params.holdHours,
    allowedVenues:
      phxAcctState.exists === false && hasNonPhoenixVenue
        ? (baseAllowed ?? (["jupiter", "gmx"] as TradeVenue[])).filter((v) => v !== "phoenix")
        : baseAllowed,
  });
  if ((!quote.ok || !quote.legs.length) && phxAcctState.exists === false && hasNonPhoenixVenue && (!baseAllowed || baseAllowed.includes("phoenix"))) {
    quote = await quoteVirtualAmm({
      symbol: params.symbol,
      side: params.side,
      sizeUsd: params.sizeUsd,
      leverage: params.leverage,
      orderType: isLimit ? "limit" : "market",
      limitPrice,
      holdHours: params.holdHours,
      allowedVenues: baseAllowed,
    });
  }
  if (!quote.ok || !quote.legs.length) {
    throw new Error(quote.reason || "No route available for this order.");
  }

  const isMulti = quote.legs.length > 1;
  const sharedBlockhash = bhRes.value.blockhash;
  const needsPhx = quote.legs.some((l) => l.venue === "phoenix");
  const freeCross = needsPhx
    ? (phxIsolatedOnly ? (await readPhoenixAccountState(params.wallet, true)).freeUsd : phxAcctState.freeUsd)
    : null;

  // Keeper legs get +15 bps cushion (within audit +30 bps cap) on multi-leg splits to keep fill rate >99%
  const keeperSlipBps = isMulti ? Math.min(500, slipBps + 15) : slipBps;

  const builtRaw = await Promise.all(
    quote.legs.map(async (leg): Promise<{ leg: typeof leg; built: { tx: string; submit: "send" | "venue"; action?: string; entry: number; worst: number | null; sizeUsd: number } }> => {
      if (leg.venue === "phoenix") {
        const phxSym = phxSymbol || leg.marketId;
        const scale = unitScaleOf(phxSym);
        const phxMark = leg.estEntry * scale;
        const phxLimPx = limitPrice ? limitPrice * scale : undefined;
        const refPxForQty = phxLimPx && quote.isRestingLimit ? phxLimPx : phxMark;
        const baseQty = refPxForQty > 0 ? leg.sizeUsd / refPxForQty : 0;
        // When limit order is resting, mark-vs-limit collateral scale protects initial margin if limit < mark
        const phxLiveMark = (venues.find((v) => v.venue === "phoenix")?.mark ?? leg.estEntry) * scale;
        const collScale = phxLimPx && phxLiveMark > phxLimPx ? phxLiveMark / phxLimPx : 1;
        const res = await buildPhoenixRelayOrder({
          wallet: params.wallet,
          symbol: phxSym,
          side: params.side,
          kind: phxLimPx ? "limit" : "market",
          price: phxLimPx,
          tif: phxLimPx ? (isMulti && !quote.isRestingLimit ? "ioc" : "gtc") : undefined,
          margin: phxIsolatedOnly ? "isolated" : "cross",
          quantity: baseQty,
          mark: phxLiveMark || phxMark,
          slippageBps: slipBps,
          subaccount: 0,
          reduceOnly: false,
          collateralNeededUsd: leg.collateralUsd * collScale,
          freeCrossMarginUsd: freeCross,
          leverage: params.leverage,
        });
        return {
          leg,
          built: {
            tx: res.tx,
            submit: "send",
            entry: leg.estEntry,
            worst: res.worst / scale,
            sizeUsd: leg.sizeUsd,
          },
        };
      }

      if (leg.venue === "jupiter") {
        const cappedJupSlip = limitPrice && leg.estEntry > 0
          ? Math.max(5, Math.min(keeperSlipBps, Math.floor(Math.abs(limitPrice / leg.estEntry - 1) * 10_000)))
          : keeperSlipBps;
        const res: Built = await jupOpen(
          {
            venue: "jupiter",
            market: leg.marketId,
            side: params.side,
            pay: "USDC",
            amount: Number(leg.collateralUsd.toFixed(4)),
            leverage: params.leverage,
            slippageBps: cappedJupSlip,
            wallet: params.wallet,
          },
          { forceLegacy: isMulti },
        );
        return {
          leg,
          built: {
            tx: res.tx,
            submit: res.submit,
            action: res.action,
            entry: res.quote.price ?? leg.estEntry,
            worst: res.quote.worst,
            sizeUsd: res.quote.sizeUsd || leg.sizeUsd,
          },
        };
      }

      const gmxScale = unitScaleOf(params.symbol);
      const res: Built = await gmxOpen(
        {
          venue: "gmx",
          market: leg.marketId,
          side: params.side,
          pay: "USDC",
          amount: Number(leg.collateralUsd.toFixed(4)),
          leverage: params.leverage,
          slippageBps: keeperSlipBps,
          wallet: params.wallet,
          ...(limitPrice ? { orderType: "limit" as const, limitPrice: limitPrice * gmxScale } : {}),
        },
        { blockhash: sharedBlockhash },
      );
      return {
        leg,
        built: {
          tx: res.tx,
          submit: "send",
          entry: res.quote.price ? res.quote.price / gmxScale : leg.estEntry,
          worst: res.quote.worst ? res.quote.worst / gmxScale : null,
          sizeUsd: res.quote.sizeUsd || leg.sizeUsd,
        },
      };
    }),
  );

  const allSendable = builtRaw.every((b) => b.built.submit === "send");
  const bundleable = isMulti && allSendable && builtRaw.length <= 5;
  const jitoTipLamports = bundleable ? BUNDLE_JITO_TIP_LAMPORTS : 0;

  // Stamp all sendable unsigned legs onto sharedBlockhash & add Jito tip to final leg when bundling
  const finalizedLegs: BuiltVirtualAmmLeg[] = [];
  const auditInputs: AuditLegInput[] = [];
  const walletLamports = await rpc<{ value: number }>("getBalance", [params.wallet, { commitment: "processed" }], 3000)
    .then((r) => Math.max(0, Number(r?.value || 0)))
    .catch(() => Infinity);
  const activeSponsor = walletLamports < 2_500_000 && (await isSponsorReady()) ? sponsorKeypair() : null;

  for (let i = 0; i < builtRaw.length; i++) {
    const { leg, built } = builtRaw[i];
    const addTip = bundleable && i === builtRaw.length - 1 ? jitoTipLamports : 0;
    const tx =
      built.submit === "send"
        ? await restampUnsignedTx(built.tx, params.wallet, sharedBlockhash, addTip, activeSponsor)
        : built.tx;
    const sim = await simulateLegOnAgave(tx);
    if (!sim.ok) {
      throw new Error(`${leg.venue.toUpperCase()} leg failed on-chain simulation: ${sim.err}`);
    }
    const bytes = Buffer.from(tx, "base64").length;
    finalizedLegs.push({
      venue: leg.venue,
      marketId: leg.marketId,
      symbol: quote.symbol,
      side: params.side,
      share: leg.share,
      sizeUsd: built.sizeUsd,
      collateralUsd: leg.collateralUsd,
      estEntry: built.entry,
      worstPrice: built.worst,
      tx,
      submit: built.submit,
      action: built.action,
      unitsConsumed: sim.unitsConsumed,
      bytes,
      synchronous: leg.synchronous,
    });
    auditInputs.push({
      venue: leg.venue,
      txBase64: tx,
      sizeUsd: built.sizeUsd,
      entryPrice: built.entry,
      worstPrice: built.worst,
      submit: built.submit,
      simulatedOk: sim.ok,
    });
  }

  // Mandatory 8-point audit gate
  const audit = auditVirtualAmmBundle({
    wallet: params.wallet,
    side: params.side,
    opening: true,
    requestedSizeUsd: params.sizeUsd,
    slippageBps: slipBps,
    limitPrice,
    legs: auditInputs,
    jitoTipLamports,
    solPriceUsd: solUsd,
    allowedSponsorPayer: activeSponsor?.publicKey.toBase58() ?? null,
  });
  if (!audit.ok) {
    throw new Error("Security audit blocked transaction: " + audit.reasons[0]);
  }
  void venues;

  return {
    ok: true,
    quote,
    legs: finalizedLegs,
    bundleable,
    jitoTipLamports,
    audit,
    expiresAt: Date.now() + 40_000,
  };
}

export interface BuiltVirtualAmmCloseResult {
  ok: true;
  symbol: string;
  side: Side;
  fraction: number;
  legs: BuiltVirtualAmmLeg[];
  bundleable: boolean;
  jitoTipLamports: number;
  audit: BundleAuditResult;
  foldedDustVenues: TradeVenue[];
  expiresAt: number;
}

/**
 * 1-Click Multi-Leg Meta-Position Close (25% / 50% / 75% / 100%) with Dust-Free Unwind & 8-Point Audit.
 */
export async function buildVirtualAmmClose(params: {
  wallet: string;
  symbol: string;
  side: Side;
  fraction: number;
  slippageBps: number;
  legs: MetaLeg[];
}): Promise<BuiltVirtualAmmCloseResult> {
  if (!isAddress(params.wallet)) throw new Error("Connect a wallet first.");
  if (!params.legs.length || params.legs.length > 5) throw new Error("Between 1 and 5 position legs required.");
  const slipBps = Math.max(25, Math.min(500, Math.round(params.slippageBps || 100)));
  const totalSizeUsd = params.legs.reduce((s, l) => s + l.sizeUsd, 0);
  const metaStub: MetaPosition = {
    key: params.symbol + ":" + params.side,
    symbol: params.symbol,
    side: params.side,
    legs: params.legs,
    venues: [...new Set(params.legs.map((l) => l.venue))],
    totalSizeUsd,
    totalCollateralUsd: null,
    totalPnlUsd: null,
    roePct: null,
    vwapEntry: null,
    mark: params.legs[0]?.mark ?? null,
    effectiveLeverage: null,
    nearestLiq: null,
    nearestLiqVenue: null,
    nearestLiqDistPct: null,
  };

  const plan = planMetaClose(metaStub, params.fraction);
  if (!plan.length) throw new Error("Nothing to close for the requested fraction.");

  const { solUsd } = await loadVenueDepths(params.symbol);
  const bhRes = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 6000);
  const sharedBlockhash = bhRes.value.blockhash;
  const isMulti = plan.length > 1;
  const closeSide: Side = params.side === "long" ? "short" : "long";

  const builtRaw = await Promise.all(
    plan.map(async (item) => {
      const l = item.leg;
      if (l.venue === "phoenix") {
        const mark = l.mark || l.entry || 0;
        const qty = l.baseSize && l.baseSize > 0 ? l.baseSize * item.closeFraction : mark > 0 ? item.closeSizeUsd / mark : 0;
        const res = await buildPhoenixRelayOrder({
          wallet: params.wallet,
          symbol: l.market,
          side: closeSide,
          quantity: qty,
          mark,
          slippageBps: Math.max(slipBps, 150),
          subaccount: l.subaccount ?? 0,
          reduceOnly: true,
        });
        return {
          item,
          built: { tx: res.tx, submit: "send" as const, entry: res.entryPrice, worst: res.worst, sizeUsd: item.closeSizeUsd },
        };
      }
      if (l.venue === "jupiter") {
        const res = await jupClose(
          { venue: "jupiter", position: l.id, wallet: params.wallet, slippageBps: slipBps, receive: "USDC" },
          { fraction: item.closeFraction, forceLegacy: isMulti },
        );
        return {
          item,
          built: { tx: res.tx, submit: res.submit, action: res.action, entry: res.quote.price ?? l.mark ?? 0, worst: res.quote.worst, sizeUsd: res.quote.sizeUsd || item.closeSizeUsd },
        };
      }
      const res = await gmxClose(
        { venue: "gmx", position: l.id, wallet: params.wallet, slippageBps: slipBps, receive: "USDC" },
        { fraction: item.closeFraction, blockhash: sharedBlockhash },
      );
      return {
        item,
        built: { tx: res.tx, submit: "send" as const, entry: res.quote.price ?? l.mark ?? 0, worst: res.quote.worst, sizeUsd: res.quote.sizeUsd || item.closeSizeUsd },
      };
    }),
  );

  const allSendable = builtRaw.every((b) => b.built.submit === "send");
  const bundleable = isMulti && allSendable && builtRaw.length <= 5;
  const jitoTipLamports = bundleable ? BUNDLE_JITO_TIP_LAMPORTS : 0;
  const targetCloseUsd = plan.reduce((s, p) => s + p.closeSizeUsd, 0);

  const finalizedLegs: BuiltVirtualAmmLeg[] = [];
  const auditInputs: AuditLegInput[] = [];
  const closeWalletLamports = await rpc<{ value: number }>("getBalance", [params.wallet, { commitment: "processed" }], 3000)
    .then((r) => Math.max(0, Number(r?.value || 0)))
    .catch(() => Infinity);
  const activeCloseSponsor = closeWalletLamports < 2_500_000 && (await isSponsorReady()) ? sponsorKeypair() : null;

  for (let i = 0; i < builtRaw.length; i++) {
    const { item, built } = builtRaw[i];
    const addTip = bundleable && i === builtRaw.length - 1 ? jitoTipLamports : 0;
    const tx =
      built.submit === "send"
        ? await restampUnsignedTx(built.tx, params.wallet, sharedBlockhash, addTip, activeCloseSponsor)
        : built.tx;
    const sim = await simulateLegOnAgave(tx);
    if (!sim.ok) throw new Error(`${item.leg.venue.toUpperCase()} close simulation failed: ${sim.err}`);
    finalizedLegs.push({
      venue: item.leg.venue,
      marketId: item.leg.market,
      symbol: params.symbol,
      side: params.side,
      share: targetCloseUsd > 0 ? built.sizeUsd / targetCloseUsd : 1,
      sizeUsd: built.sizeUsd,
      collateralUsd: 0,
      estEntry: built.entry,
      worstPrice: built.worst,
      tx,
      submit: built.submit,
      action: built.action,
      unitsConsumed: sim.unitsConsumed,
      bytes: Buffer.from(tx, "base64").length,
      synchronous: item.leg.venue === "phoenix",
    });
    auditInputs.push({
      venue: item.leg.venue,
      txBase64: tx,
      sizeUsd: built.sizeUsd,
      entryPrice: built.entry || null,
      worstPrice: built.worst,
      submit: built.submit,
      simulatedOk: sim.ok,
    });
  }

  const audit = auditVirtualAmmBundle({
    wallet: params.wallet,
    side: params.side,
    opening: false,
    requestedSizeUsd: targetCloseUsd,
    slippageBps: Math.max(slipBps, 150),
    legs: auditInputs,
    jitoTipLamports,
    solPriceUsd: solUsd,
    allowedSponsorPayer: activeCloseSponsor?.publicKey.toBase58() ?? null,
  });
  if (!audit.ok) throw new Error("Security audit blocked close bundle: " + audit.reasons[0]);

  return {
    ok: true,
    symbol: params.symbol,
    side: params.side,
    fraction: params.fraction,
    legs: finalizedLegs,
    bundleable,
    jitoTipLamports,
    audit,
    foldedDustVenues: plan.filter((p) => p.foldedDust).map((p) => p.leg.venue),
    expiresAt: Date.now() + 40_000,
  };
}
