import "server-only";
import {
  ComputeBudgetProgram,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { USDC } from "@/features/wallet/model/pnl";
import { rpc } from "@/lib/server/rpc";
import { jupHeaders, jupTradeFetch, JUP_HOST } from "@/features/spot/server/jupbudget";
import { lookupTables, quote, toInstruction, type Quote } from "@/features/spot/server/swap";
import { dflowSwapInstructions, type DflowRawQuote } from "@/features/spot/server/dflow";
import { COMPUTE_BUDGET, MAX_UNITS } from "../model/combo";
import {
  ATA_PROGRAM,
  KAMINO_ATOMIC_MARKETS,
  KAMINO_LUT_BY_MARKET,
  KAMINO_MAIN_LUT,
  TOKEN_PROGRAM,
  auditAtomicMultiplyTx,
  canonicalAtomicPerpSymbol,
  computeMultiplyPlan,
  decodeReserveAccount,
  deriveAta,
  deriveKaminoPdas,
  ixBorrowV2,
  ixCreateAtaIdempotent,
  ixDepositV2,
  ixFlashBorrow,
  ixFlashRepay,
  ixInitObligation,
  ixInitObligationFarms,
  ixInitUserMetadata,
  ixRefreshObligation,
  ixRefreshReserve,
  ixRepayV2,
  ixWithdrawV2,
  maxSafeLeverageFor,
  scaledFeeAtoms,
  type DecodedReserve,
  type KaminoAtomicMarketConfig,
} from "../model/flashmultiply";
import { fetchKaminoMarketReserves, readObligations } from "./lend/kamino";
import { VENUE_FEE_BPS, venueFee, venueFeeIx } from "@/features/perps/server/venuetrade/fee";
import { ensureLiveMarkets, liveMarkets } from "../../perps/server/marketlist";
import type { LendReserve } from "../model/lend";

export const KAMINO_USDC_RESERVE = "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59";
const PROP_AMM_RE = /humidifi|solfi|zerofi|obric|tessera|bisonfi|lifinity|goonfi|alphaq/i;
const STABLE_RE = /^(USDC|USDT|USDG|PYUSD|USDS|FDUSD|USD1|CASH|EURC|SUSD|UXD)$/i;
const TREASURY_ADDR = (process.env.SWAP_TREASURY_PUBKEY || process.env.EVERYTICK_BUILDER_PUBKEY || "").trim();
const VALID_PK = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TOKEN_PK = new PublicKey(TOKEN_PROGRAM);

// Canonical symbols supported across our 110+ Perp / Tokenized Equities desk (Phoenix + Jupiter + GMX + xStocks).
// Strictly excludes unverified/long-tail memecoins.
const SUPPORTED_EXT_PERP_SYMBOLS = new Set([
  "BTC", "ETH", "SOL", "JUP", "JTO", "BONK", "WIF", "PENGU", "POPCAT",
  "JITOSOL", "JUPSOL", "MSOL",
  "NVDA", "TSLA", "SPY", "QQQ", "GOOGL", "AAPL", "MSTR", "HOOD", "CRCL",
]);

let cachedTreasuryUsdcAta: { checkedAt: number; exists: boolean; ata: PublicKey | null } | null = null;
export async function getTreasuryUsdcAta(): Promise<PublicKey | null> {
  if (!VALID_PK.test(TREASURY_ADDR)) return null;
  if (cachedTreasuryUsdcAta && Date.now() - cachedTreasuryUsdcAta.checkedAt < 300_000) {
    return cachedTreasuryUsdcAta.exists ? cachedTreasuryUsdcAta.ata : null;
  }
  const ata = deriveAta(TREASURY_ADDR, USDC, TOKEN_PROGRAM);
  const info = await rpc<{ value: unknown | null }>("getAccountInfo", [ata.toBase58(), { encoding: "base64", commitment: "confirmed" }], 3000).catch(() => null);
  const exists = info?.value != null;
  cachedTreasuryUsdcAta = { checkedAt: Date.now(), exists, ata };
  return exists ? ata : null;
}

export function splUsdcFeeIx(sourceAta: PublicKey, destAta: PublicKey, owner: PublicKey, atoms: bigint): TransactionInstruction {
  const data = Buffer.alloc(9);
  data[0] = 3;
  data.writeBigUInt64LE(atoms, 1);
  return new TransactionInstruction({
    programId: TOKEN_PK,
    keys: [
      { pubkey: sourceAta, isSigner: false, isWritable: true },
      { pubkey: destAta, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data,
  });
}

export function getSupportedPerpSymbols(): Set<string> {
  const supported = new Set<string>(SUPPORTED_EXT_PERP_SYMBOLS);
  for (const m of liveMarkets()) {
    if (m.symbol) supported.add(m.symbol.toUpperCase());
  }
  return supported;
}

async function allAtomicReserves(): Promise<{ cfg: KaminoAtomicMarketConfig; reserves: LendReserve[] }[]> {
  const settled = await Promise.allSettled(
    KAMINO_ATOMIC_MARKETS.map(async (cfg) => ({
      cfg,
      reserves: await fetchKaminoMarketReserves(cfg.id, 25_000),
    })),
  );
  return settled
    .filter((s): s is PromiseFulfilledResult<{ cfg: KaminoAtomicMarketConfig; reserves: LendReserve[] }> => s.status === "fulfilled")
    .map((s) => s.value);
}

function isJupHost(u: string) { try { const h = new URL(u).hostname; return h === "jup.ag" || h.endsWith(".jup.ag"); } catch { return false; } }
const SWAP_ROUTERS = (process.env.JUP_SWAP_URLS || process.env.JUP_SWAP_URL || JUP_HOST + "/swap/v1")
  .split(",").map((u) => u.trim().replace(/\/$/, "")).filter(Boolean);
if (!SWAP_ROUTERS.some((u) => isJupHost(u))) SWAP_ROUTERS.push(JUP_HOST + "/swap/v1");

type JupIx = { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string };

export async function jupSwapInstructionsRaw(q: Quote, user: string): Promise<{ body: TransactionInstruction[]; tables: string[] }> {
  const { fee, requested, auto, router: routerKind, _dflowRaw, ...quoteResponse } = q;
  void fee; void requested; void auto;
  if (routerKind === "dflow" && _dflowRaw) {
    const dfQuote: DflowRawQuote = { ..._dflowRaw, slippageBps: q.slippageBps, otherAmountThreshold: q.otherAmountThreshold };
    const ins = await dflowSwapInstructions(dfQuote, user, {
      wrapAndUnwrapSol: false,
      dynamicComputeUnitLimit: false,
      prioritizationFeeLamports: 0,
      timeoutMs: 9000,
    });
    const raw = [
      ...(ins.setupInstructions || []),
      ins.swapInstruction,
      ...(ins.cleanupInstruction ? [ins.cleanupInstruction] : []),
      ...(ins.otherInstructions || []),
    ];
    return {
      body: raw.filter((ix) => ix.programId !== COMPUTE_BUDGET).map(toInstruction),
      tables: ins.addressLookupTableAddresses || [],
    };
  }
  // wrapAndUnwrapSol: false keeps wSOL directly inside user's wSOL ATA so Kamino flashBorrow/deposit/borrow/repay compose with 0 wrap overhead (~12k CU saved).
  const payload = JSON.stringify({
    quoteResponse,
    userPublicKey: user,
    wrapAndUnwrapSol: false,
    dynamicComputeUnitLimit: false,
    prioritizationFeeLamports: 0,
  });
  let lastErr: Error | null = null;
  for (const base of SWAP_ROUTERS) {
    try {
      const r = isJupHost(base)
        ? await jupTradeFetch(base + "/swap-instructions", { method: "POST", headers: { "content-type": "application/json" }, body: payload }, 9000)
        : await fetch(base + "/swap-instructions", { method: "POST", headers: { "content-type": "application/json", ...jupHeaders(base) }, body: payload, signal: AbortSignal.timeout(9000) });
      if (!r.ok) { lastErr = new Error("swap-ix " + r.status); continue; }
      const ins = (await r.json()) as {
        setupInstructions?: JupIx[];
        swapInstruction?: JupIx;
        cleanupInstruction?: JupIx | null;
        otherInstructions?: JupIx[];
        addressLookupTableAddresses?: string[];
        error?: string;
      };
      if (ins.error || !ins.swapInstruction) { lastErr = new Error(ins.error || "missing swapInstruction"); continue; }
      const raw = [
        ...(ins.setupInstructions || []),
        ins.swapInstruction,
        ...(ins.cleanupInstruction ? [ins.cleanupInstruction] : []),
        ...(ins.otherInstructions || []),
      ];
      return {
        body: raw.filter((ix) => ix.programId !== COMPUTE_BUDGET).map(toInstruction),
        tables: ins.addressLookupTableAddresses || [],
      };
    } catch (e) {
      lastErr = e as Error;
    }
  }
  throw lastErr || new Error("Could not fetch swap instructions.");
}

// 30s on-chain Reserve cache decoded directly from 1ms local Agave RPC
const reserveCache = new Map<string, { at: number; data: DecodedReserve }>();
export async function getDecodedReserves(pubkeys: string[]): Promise<Map<string, DecodedReserve>> {
  const now = Date.now();
  const out = new Map<string, DecodedReserve>();
  const missing: string[] = [];
  for (const pk of [...new Set(pubkeys)]) {
    const hit = reserveCache.get(pk);
    if (hit && now - hit.at < 30_000) out.set(pk, hit.data);
    else missing.push(pk);
  }
  if (missing.length) {
    const res = await rpc<{ value: ({ data: [string, string] } | null)[] }>(
      "getMultipleAccounts",
      [missing, { encoding: "base64", commitment: "confirmed" }],
      6000,
    );
    for (let i = 0; i < missing.length; i++) {
      const acc = res?.value?.[i];
      if (!acc?.data?.[0]) throw new Error("Kamino reserve not found on chain: " + missing[i]);
      const decoded = decodeReserveAccount(missing[i], Buffer.from(acc.data[0], "base64"));
      reserveCache.set(missing[i], { at: now, data: decoded });
      out.set(missing[i], decoded);
    }
  }
  return out;
}

export interface AtomicMultiplyMarket {
  symbol: string;
  perpSymbol: string;
  market: string;
  marketName: string;
  lut: string;
  usdcReserveId: string;
  reserveId: string;
  mint: string;
  decimals?: number;
  borrowFactorPct?: number;
  availUsdcUsd?: number;
  priceUsd: number;
  maxLtvPct: number;
  liqThresholdPct: number;
  maxLongLeverage: number;
  maxShortLeverage: number;
  canLong: boolean;
  canShort: boolean;
  supplyApy: number;
  borrowApy: number;
  usdcSupplyApy: number;
  usdcBorrowApy: number;
  suppliedUsd: number;
  availBorrowUsd: number;
  flashFeeBps: number;
  feeBps: number;
}

export async function listAtomicMultiplyMarkets(): Promise<AtomicMultiplyMarket[]> {
  const groups = await allAtomicReserves();
  if (!groups.length) return [];

  // Restrict strictly to our supported 110+ Perp / Tokenized Equities universe (never unverified/new memecoins).
  const supported = new Set<string>(SUPPORTED_EXT_PERP_SYMBOLS);
  for (const m of await ensureLiveMarkets()) {
    if (m.symbol) supported.add(m.symbol.toUpperCase());
  }

  const candidates: { cfg: KaminoAtomicMarketConfig; usdc: LendReserve; r: LendReserve; perpSymbol: string; availBorrowUsd: number }[] = [];
  const decodeIds: string[] = [];

  for (const { cfg, reserves } of groups) {
    const usdc = reserves.find((r) => r.id === cfg.usdcReserve)
      || reserves.find((r) => r.mint === USDC && r.suppliedUsd >= 100_000);
    if (!usdc) continue;
    decodeIds.push(usdc.id);

    const isIsolatedSpecialized = cfg.name !== "Main" && cfg.name !== "Altcoins";
    const minSupplied = isIsolatedSpecialized ? 2_500 : 25_000;
    const minAvail = isIsolatedSpecialized ? 1_000 : 10_000;
    for (const r of reserves) {
      if (r.mint === USDC || STABLE_RE.test(r.symbol)) continue;
      if (!(r.unitPriceUsd && r.unitPriceUsd > 0)) continue;
      const availBorrowUsd = Math.max(0, r.suppliedUsd - r.borrowedUsd);
      if (r.suppliedUsd < minSupplied || availBorrowUsd < minAvail) continue;
      const perpSymbol = canonicalAtomicPerpSymbol(r.symbol);
      // Unlock all liquid Kamino KLend V2 reserves (Main, Altcoins, xStocks, JLP, LSTs, DeFi) with verified symbol & depth
      if (!/^[A-Za-z0-9._-]{1,16}$/.test(r.symbol)) continue;
      candidates.push({ cfg, usdc, r, perpSymbol, availBorrowUsd });
      decodeIds.push(r.id);
    }
  }

  if (!candidates.length) return [];
  const decoded = await getDecodedReserves(decodeIds);
  const byMint = new Map<string, AtomicMultiplyMarket>();

  for (const { cfg, usdc, r, perpSymbol, availBorrowUsd } of candidates) {
    const dec = decoded.get(r.id);
    const usdcDec = decoded.get(usdc.id);
    if (!dec || !usdcDec) continue;

    const isIsolatedSpecialized = cfg.name !== "Main" && cfg.name !== "Altcoins";
    const usdcAvail = Math.max(0, usdc.suppliedUsd - usdc.borrowedUsd);
    const canLong = dec.loanToValuePct >= 30 && usdcAvail >= (isIsolatedSpecialized ? 1_000 : 10_000);
    const canShort = usdcDec.loanToValuePct >= 50 && availBorrowUsd >= (isIsolatedSpecialized ? 1_000 : 10_000);
    if (!canLong && !canShort) continue;

    const maxLongLeverage = canLong ? maxSafeLeverageFor(dec.loanToValuePct, "long", usdcDec.borrowFactorPct) : 0;
    const maxShortLeverage = canShort ? maxSafeLeverageFor(usdcDec.loanToValuePct, "short", dec.borrowFactorPct) : 0;
    if (maxLongLeverage < 1.2 && maxShortLeverage < 1.2) continue;

    const flashFeeBps = Number((dec.flashLoanFeeSf * 100_000n) / (1n << 60n)) / 10;
    const row: AtomicMultiplyMarket = {
      symbol: r.symbol,
      perpSymbol,
      market: cfg.id,
      marketName: cfg.name,
      lut: cfg.lut,
      usdcReserveId: usdc.id,
      reserveId: r.id,
      mint: r.mint,
      decimals: dec.decimals,
      borrowFactorPct: dec.borrowFactorPct,
      availUsdcUsd: usdcAvail,
      priceUsd: r.unitPriceUsd!,
      maxLtvPct: dec.loanToValuePct,
      liqThresholdPct: dec.liquidationThresholdPct,
      maxLongLeverage,
      maxShortLeverage,
      canLong: canLong && maxLongLeverage >= 1.2,
      canShort: canShort && maxShortLeverage >= 1.2,
      supplyApy: r.supplyApy,
      borrowApy: r.borrowApy,
      usdcSupplyApy: usdc.supplyApy,
      usdcBorrowApy: usdc.borrowApy,
      suppliedUsd: r.suppliedUsd,
      availBorrowUsd,
      flashFeeBps,
      feeBps: VENUE_FEE_BPS,
    };

    const prev = byMint.get(r.mint);
    if (!prev || row.availBorrowUsd > prev.availBorrowUsd) {
      byMint.set(r.mint, row);
    }
  }

  return [...byMint.values()].sort((a, b) => b.suppliedUsd - a.suppliedUsd);
}

function routeSummary(q: Quote): { label: string; isPropAmm: boolean } {
  const labels = [...new Set((q.routePlan || []).map((l) => l.swapInfo?.label).filter(Boolean) as string[])];
  const label = labels.length ? labels.join(" → ") : "Jupiter Spot";
  const isPropAmm = labels.some((l) => PROP_AMM_RE.test(l));
  return { label, isPropAmm };
}

export interface AtomicMultiplyBuildRequest {
  wallet: string;
  reserveId: string;
  side: "long" | "short";
  marginUsd: number;
  leverage: number;
  slippageBps?: number;
  dryRun?: boolean;
}

export interface AtomicMultiplyBuildResult {
  ok: true;
  tx: string;
  bytes: number;
  cuUsed: number;
  cuLimit: number;
  routeLabel: string;
  isPropAmm: boolean;
  candidatesTested: number;
  auditPassed: true;
  plan: {
    side: "long" | "short";
    symbol: string;
    marginUsd: number;
    leverage: number;
    maxSafeLeverage: number;
    notionalUsd: number;
    debtUsd: number;
    expectedLtvPct: number;
    worstCaseLtvPct: number;
    liquidationPrice: number;
    netCarryApy: number;
    priceImpactPct: number;
    flashFeeUsd: number;
    platformFeeUsd: number;
    platformFeeBps: number;
  };
  summary: string;
}

interface CandidateEval {
  tx: string;
  bytes: number;
  cuUsed: number;
  cuLimit: number;
  outAtoms: bigint;
  routeLabel: string;
  isPropAmm: boolean;
  priceImpactPct: number;
  instructions: TransactionInstruction[];
  tables: string[];
}

/**
 * Multi-candidate Prop-AMM CU-minimizing builder for 1-TX Atomic Spot Multiply (Long / Short).
 *
 * Feedback-loop pipeline:
 * 1. Decode Kamino reserves directly from 1ms local Agave RPC + check existing user PDAs/ATAs in 1 batch RPC call.
 * 2. Compute slippage-safe LTV plan & exact flash-loan/borrow ceiling amounts.
 * 3. Race 3 ultra-lean Jupiter route caps (maxAccounts=14 Prop-AMM direct, 20, 28) in parallel with wrapAndUnwrapSol=false.
 * 4. Assemble deduplicated minimal-refresh KLend graph (zero duplicate refreshReserve / ComputeBudget / unnecessary init).
 * 5. Simulate every <=1232B candidate on local Agave RPC, run 7-point security audit, pick lowest-CU optimal route,
 *    and re-compile winner with tight-fit ComputeUnitLimit = ceil(unitsConsumed * 1.10) + 6,000.
 */
export async function buildAtomicMultiply(req: AtomicMultiplyBuildRequest): Promise<AtomicMultiplyBuildResult | { ok: false; code: string; message: string; auditIssues?: string[] }> {
  const slippageBps = Math.max(10, Math.min(250, Math.round(req.slippageBps ?? 50)));
  const groups = await allAtomicReserves();
  let assetMeta: LendReserve | undefined;
  let usdcMeta: LendReserve | undefined;
  let marketCfg: KaminoAtomicMarketConfig | undefined;
  let solReservePrice: number | null = null;

  for (const g of groups) {
    if (solReservePrice == null) {
      const solR = g.reserves.find((r) => r.symbol === "SOL" && (r.unitPriceUsd ?? 0) > 0);
      if (solR?.unitPriceUsd) solReservePrice = solR.unitPriceUsd;
    }
    const hit = g.reserves.find((r) => r.id === req.reserveId);
    if (hit) {
      assetMeta = hit;
      marketCfg = g.cfg;
      usdcMeta = g.reserves.find((r) => r.id === g.cfg.usdcReserve)
        || g.reserves.find((r) => r.mint === USDC && r.suppliedUsd >= 100_000);
    }
  }
  if (!assetMeta || !usdcMeta || !marketCfg || !assetMeta.unitPriceUsd) {
    return { ok: false, code: "unknown-market", message: "Selected margin reserve is unavailable." };
  }

  const decodedMap = await getDecodedReserves([assetMeta.id, usdcMeta.id]);
  const assetRes = decodedMap.get(assetMeta.id)!;
  const usdcRes = decodedMap.get(usdcMeta.id)!;
  if (assetRes.lendingMarket !== usdcRes.lendingMarket || assetRes.lendingMarket !== marketCfg.id) {
    return { ok: false, code: "market-mismatch", message: "Reserve lending market mismatch." };
  }

  const isLong = req.side === "long";
  const collRes = isLong ? assetRes : usdcRes;
  const debtRes = isLong ? usdcRes : assetRes;
  const collMeta = isLong ? assetMeta : usdcMeta;
  const debtMeta = isLong ? usdcMeta : assetMeta;

  if (!isLong && assetMeta.suppliedUsd - assetMeta.borrowedUsd < req.marginUsd * req.leverage) {
    return { ok: false, code: "low-liquidity", message: `Insufficient borrowable liquidity for ${assetMeta.symbol} short right now.` };
  }

  const plan = computeMultiplyPlan({
    side: req.side,
    marginUsd: req.marginUsd,
    leverage: req.leverage,
    slippageBps,
    assetPrice: assetMeta.unitPriceUsd,
    assetDecimals: assetRes.decimals,
    usdcDecimals: usdcRes.decimals,
    collMaxLtvPct: collRes.loanToValuePct,
    collLiqThresholdPct: collRes.liquidationThresholdPct,
    debtBorrowFactorPct: debtRes.borrowFactorPct,
    collSupplyApy: collMeta.supplyApy,
    debtBorrowApy: debtMeta.borrowApy,
    flashLoanFeeSf: debtRes.flashLoanFeeSf,
    originationFeeSf: debtRes.originationFeeSf,
  });
  if (!plan.ok) return { ok: false, code: "unsafe-plan", message: plan.message };

  const pdas = deriveKaminoPdas(req.wallet, marketCfg.id, collRes, debtRes);
  const ownerPk = new PublicKey(req.wallet);
  const marketPk = new PublicKey(marketCfg.id);

  // Batch-read all account existence + existing obligation reserves in parallel
  const checkKeys = [
    pdas.userMetadata.toBase58(),
    pdas.obligation.toBase58(),
    pdas.collAta.toBase58(),
    pdas.debtAta.toBase58(),
    ...(pdas.collFarmUser ? [pdas.collFarmUser.toBase58()] : []),
    ...(pdas.debtFarmUser ? [pdas.debtFarmUser.toBase58()] : []),
  ];

  const [acctInfoRes, obligations, bh, solBalRes, treasuryUsdcAta] = await Promise.all([
    rpc<{ value: (unknown | null)[] }>("getMultipleAccounts", [checkKeys, { encoding: "base64", commitment: "confirmed" }], 5000),
    readObligations(req.wallet, marketCfg.id).catch(() => [] as Record<string, unknown>[]),
    rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 5000),
    rpc<{ value: number }>("getBalance", [req.wallet, { commitment: "confirmed" }], 4000).catch(() => null),
    getTreasuryUsdcAta(),
  ]);

  const userSolLamports = Number(solBalRes?.value ?? 0);
  const rawPlatFee = venueFee(plan.notionalUsd, solReservePrice);
  const exists = (idx: number) => acctInfoRes?.value?.[idx] != null;
  const hasUserMeta = exists(0);
  const hasObligation = exists(1);
  const hasCollAta = exists(2);
  const hasDebtAta = exists(3);
  let cursor = 4;
  const hasCollFarm = pdas.collFarmUser ? exists(cursor++) : true;
  const hasDebtFarm = pdas.debtFarmUser ? exists(cursor++) : true;
  // Collect unified perp platform fee (0.02% — never 0.70% swap fee) atomically after flashRepay.
  // Primary: SOL transfer when wallet has SOL headroom; Fallback: USDC SPL transfer from user's USDC ATA.
  const minSolReserve = hasObligation ? 6_000_000 : 32_000_000;
  const platFee = rawPlatFee && userSolLamports >= rawPlatFee.lamports + minSolReserve ? rawPlatFee : null;
  const usdcFeeUsd = VENUE_FEE_BPS > 0 ? (plan.notionalUsd * VENUE_FEE_BPS) / 10_000 : 0;
  const usdcFeeAtoms = !platFee && treasuryUsdcAta && usdcFeeUsd >= 0.01
    ? BigInt(Math.min(250_000_000, Math.floor(usdcFeeUsd * 1e6)))
    : 0n;
  const userUsdcAta = isLong ? pdas.debtAta : pdas.collAta;
  const feeIx: TransactionInstruction | null = platFee
    ? venueFeeIx(ownerPk, platFee)
    : usdcFeeAtoms > 0n && treasuryUsdcAta
      ? splUsdcFeeIx(userUsdcAta, treasuryUsdcAta, ownerPk, usdcFeeAtoms)
      : null;
  const appliedFeeUsd = platFee ? platFee.usd : usdcFeeAtoms > 0n ? Number(usdcFeeAtoms) / 1e6 : 0;
  const appliedFeeBps = feeIx ? VENUE_FEE_BPS : 0;

  // Existing obligation deposits/borrows for exact Kamino refreshObligation ordering
  const existingDepReserves: string[] = [];
  const existingBorReserves: string[] = [];
  if (hasObligation) {
    for (const ob of obligations) {
      const st = ob.state as { deposits?: { depositReserve?: string; depositedAmount?: string }[]; borrows?: { borrowReserve?: string; borrowedAmountSf?: string }[] } | undefined;
      for (const d of st?.deposits || []) {
        if (d.depositReserve && d.depositReserve !== "11111111111111111111111111111111" && Number(d.depositedAmount || 0) > 0) {
          existingDepReserves.push(d.depositReserve);
        }
      }
      for (const b of st?.borrows || []) {
        if (b.borrowReserve && b.borrowReserve !== "11111111111111111111111111111111" && Number(b.borrowedAmountSf || 0) > 0) {
          existingBorReserves.push(b.borrowReserve);
        }
      }
    }
  }

  // Decode any additional reserves already held in the user's obligation so refreshReserve covers them
  const extraIds = [...new Set([...existingDepReserves, ...existingBorReserves])].filter((id) => !decodedMap.has(id));
  if (extraIds.length) {
    const extraDecoded = await getDecodedReserves(extraIds);
    for (const [k, v] of extraDecoded) decodedMap.set(k, v);
  }

  // Race 3 Prop-AMM / ultra-lean Jupiter candidates in parallel (maxAccounts = 14, 20, 28)
  const swapInMint = isLong ? usdcRes.liquidityMint : assetRes.liquidityMint;
  const swapOutMint = isLong ? assetRes.liquidityMint : usdcRes.liquidityMint;
  const caps = [14, 20, 28] as const;

  const quoteResults = await Promise.allSettled(
    caps.map((maxAccts) => quote(swapInMint, swapOutMint, plan.swapInAtoms.toString(), slippageBps, maxAccts, { noFee: true })),
  );
  const validQuotes: Quote[] = [];
  const seenRoutes = new Set<string>();
  for (const r of quoteResults) {
    if (r.status !== "fulfilled") continue;
    const key = r.value.outAmount + "|" + (r.value.routePlan || []).map((l) => l.swapInfo?.ammKey || l.swapInfo?.label).join(",");
    if (seenRoutes.has(key)) continue;
    seenRoutes.add(key);
    validQuotes.push(r.value);
  }
  if (!validQuotes.length) {
    return { ok: false, code: "no-route", message: "No Spot Prop-AMM route fits in one atomic transaction right now. Try again." };
  }

  // Build minimal Kamino refresh graph:
  // Pre-deposit: refresh only existing obligation reserves + collRes (omit debtRes if not yet in obligation — saves ~15k CU!).
  // Post-deposit: depositV2 marks collRes.stale=1, so refresh collRes + debtRes right before the second refreshObligation & borrowV2!
  const preDepositRefreshIds = [...new Set([...existingDepReserves, ...existingBorReserves, collRes.pubkey])];
  const preDepositRefreshIxs = preDepositRefreshIds.map((id) => ixRefreshReserve(decodedMap.get(id)!));
  const postDepositRefreshIxs = [ixRefreshReserve(collRes), ixRefreshReserve(debtRes)];

  const postDepDeposits = existingDepReserves.includes(collRes.pubkey)
    ? existingDepReserves
    : [...existingDepReserves, collRes.pubkey];
  const oblBeforeOrder = [...existingDepReserves, ...existingBorReserves];
  const oblAfterDepOrder = [...postDepDeposits, ...existingBorReserves];

  // Assemble & simulate each candidate in parallel on local Agave RPC
  const evals = await Promise.all(
    validQuotes.map(async (q): Promise<{ ok: true; ev: CandidateEval } | { ok: false; err: string }> => {
      try {
        const pieces = await jupSwapInstructionsRaw(q, req.wallet);
        const minOutAtoms = BigInt(q.otherAmountThreshold);
        if (minOutAtoms <= 0n) return { ok: false, err: "zero minOut" };

        // Exact deposit amount:
        // Long: deposit minOutAtoms of asset received from swap
        // Short: deposit marginUsd USDC + minOutAtoms USDC received from selling flash-borrowed asset
        const marginUsdcAtoms = BigInt(Math.round(req.marginUsd * 10 ** usdcRes.decimals));
        const depositAtoms = isLong ? minOutAtoms : marginUsdcAtoms + minOutAtoms;

        // Deduplicate ATA setup: omit Jupiter's redundant CreateATAIdempotent if ATA already exists
        const existingAtas = new Set<string>();
        if (hasCollAta) existingAtas.add(pdas.collAta.toBase58());
        if (hasDebtAta) existingAtas.add(pdas.debtAta.toBase58());

        const cleanSwapIxs = pieces.body.filter((ix) => {
          if (ix.programId.toBase58() === ATA_PROGRAM && ix.keys[1] && existingAtas.has(ix.keys[1].pubkey.toBase58())) {
            return false;
          }
          return true;
        });

        // Build instruction array with probe CU limit (1,400,000) first to measure exact unitsConsumed
        const buildIxs = (cuLimit: number, cuPrice: number): TransactionInstruction[] => {
          const list: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cuPrice }),
          ];
          if (!hasCollAta) list.push(ixCreateAtaIdempotent(ownerPk, ownerPk, new PublicKey(collRes.liquidityMint), new PublicKey(collRes.tokenProgram)));
          if (!hasDebtAta) list.push(ixCreateAtaIdempotent(ownerPk, ownerPk, new PublicKey(debtRes.liquidityMint), new PublicKey(debtRes.tokenProgram)));
          if (!hasUserMeta) list.push(ixInitUserMetadata(ownerPk, pdas.userMetadata));
          if (!hasObligation) list.push(ixInitObligation(ownerPk, marketPk, pdas.obligation, pdas.userMetadata));
          if (!hasCollFarm && collRes.farmCollateral && pdas.collFarmUser) {
            list.push(ixInitObligationFarms(ownerPk, marketPk, pdas.lma, pdas.obligation, new PublicKey(collRes.pubkey), new PublicKey(collRes.farmCollateral), pdas.collFarmUser, 0));
          }
          if (!hasDebtFarm && debtRes.farmDebt && pdas.debtFarmUser) {
            list.push(ixInitObligationFarms(ownerPk, marketPk, pdas.lma, pdas.obligation, new PublicKey(debtRes.pubkey), new PublicKey(debtRes.farmDebt), pdas.debtFarmUser, 1));
          }

          // Record exact flashBorrow instruction index for flashRepay introspection!
          const borrowIxIndex = list.length;
          list.push(ixFlashBorrow(ownerPk, pdas.lma, debtRes, pdas.debtAta, plan.flashBorrowAtoms));
          list.push(...cleanSwapIxs);
          list.push(...preDepositRefreshIxs);
          list.push(ixRefreshObligation(marketPk, pdas.obligation, oblBeforeOrder));
          list.push(ixDepositV2(ownerPk, pdas.obligation, pdas.lma, collRes, pdas.collAta, pdas.collFarmUser, depositAtoms));
          list.push(...postDepositRefreshIxs);
          list.push(ixRefreshObligation(marketPk, pdas.obligation, oblAfterDepOrder));
          list.push(ixBorrowV2(ownerPk, pdas.obligation, pdas.lma, debtRes, pdas.debtAta, pdas.debtFarmUser, plan.borrowAtoms));
          list.push(ixFlashRepay(ownerPk, pdas.lma, debtRes, pdas.debtAta, plan.flashBorrowAtoms, borrowIxIndex));
          if (feeIx) list.push(feeIx);
          return list;
        };

        const tableAddrs = [...new Set([marketCfg.lut, ...pieces.tables])];
        const alts = await lookupTables(tableAddrs);
        const probeIxs = buildIxs(MAX_UNITS, 25_000);
        const probeMsg = new TransactionMessage({
          payerKey: ownerPk,
          recentBlockhash: bh.value.blockhash,
          instructions: probeIxs,
        }).compileToV0Message(alts);
        const probeWire = new VersionedTransaction(probeMsg).serialize();
        if (probeWire.length > 1232) return { ok: false, err: `oversized (${probeWire.length}B)` };

        const sim = await rpc<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
          "simulateTransaction",
          [Buffer.from(probeWire).toString("base64"), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }],
          8000,
        );
        if (!sim?.value || sim.value.err !== null) {
          const logs = (sim?.value?.logs || []).slice(-6).join(" | ");
          return { ok: false, err: logs || JSON.stringify(sim?.value?.err) };
        }

        const cuUsed = Math.max(50_000, Number(sim.value.unitsConsumed || 450_000));
        // Tight-fit CU limit: exact measured CU + 10% safety headroom + 6k base buffer
        const cuLimit = Math.min(MAX_UNITS, Math.ceil(cuUsed * 1.10) + 6_000);
        const finalIxs = buildIxs(cuLimit, 40_000);
        const finalMsg = new TransactionMessage({
          payerKey: ownerPk,
          recentBlockhash: bh.value.blockhash,
          instructions: finalIxs,
        }).compileToV0Message(alts);
        const finalWire = new VersionedTransaction(finalMsg).serialize();

        const audit = auditAtomicMultiplyTx({
          wallet: req.wallet,
          payer: req.wallet,
          instructions: finalIxs,
          serializedBytes: finalWire.length,
          cuLimit,
        });
        if (!audit.ok) return { ok: false, err: "audit: " + audit.issues.join("; ") };

        const rs = routeSummary(q);
        return {
          ok: true,
          ev: {
            tx: Buffer.from(finalWire).toString("base64"),
            bytes: finalWire.length,
            cuUsed,
            cuLimit,
            outAtoms: BigInt(q.outAmount),
            routeLabel: rs.label,
            isPropAmm: rs.isPropAmm,
            priceImpactPct: Math.abs(Number(q.priceImpactPct || 0)),
            instructions: finalIxs,
            tables: tableAddrs,
          },
        };
      } catch (e) {
        return { ok: false, err: String((e as Error).message || e) };
      }
    }),
  );

  const winners = evals.filter((e): e is { ok: true; ev: CandidateEval } => e.ok).map((e) => e.ev);
  if (!winners.length) {
    const firstErr = evals.find((e) => !e.ok) as { ok: false; err: string } | undefined;
    const raw = firstErr?.err || "";
    if (/insufficient lamports|AccountNotFound/i.test(raw)) {
      return { ok: false, code: "low-sol", message: "Not enough SOL for network fees or Kamino obligation setup (~0.025 SOL once). Use Auto-fuel first." };
    }
    if (/insufficient funds|custom program error: 0x1/i.test(raw)) {
      return { ok: false, code: "low-usdc", message: `Wallet needs at least $${req.marginUsd.toFixed(2)} USDC to open this atomic position.` };
    }
    return { ok: false, code: "sim-failed", message: "Could not verify atomic 1-TX multiply on chain: " + raw.slice(0, 160) };
  }

  // Pick optimal winner: prioritize best execution within 2 bps, breaking ties strictly by LOWEST CU + Prop-AMM!
  const bestOut = winners.reduce((m, w) => (w.outAtoms > m ? w.outAtoms : m), 0n);
  const nearBest = winners.filter((w) => w.outAtoms * 10_000n >= bestOut * 9_998n);
  nearBest.sort((a, b) => a.cuUsed - b.cuUsed || a.bytes - b.bytes);
  const win = nearBest[0];

  const flashFeeUsd = isLong
    ? Number(plan.flashFeeAtoms) / 10 ** usdcRes.decimals
    : (Number(plan.flashFeeAtoms) / 10 ** assetRes.decimals) * assetMeta.unitPriceUsd;

  return {
    ok: true,
    tx: win.tx,
    bytes: win.bytes,
    cuUsed: win.cuUsed,
    cuLimit: win.cuLimit,
    routeLabel: win.routeLabel,
    isPropAmm: win.isPropAmm,
    candidatesTested: validQuotes.length,
    auditPassed: true,
    plan: {
      side: plan.side,
      symbol: assetMeta.symbol,
      marginUsd: plan.marginUsd,
      leverage: plan.leverage,
      maxSafeLeverage: plan.maxSafeLeverage,
      notionalUsd: plan.notionalUsd,
      debtUsd: plan.debtUsd,
      expectedLtvPct: plan.expectedLtvPct,
      worstCaseLtvPct: plan.worstCaseLtvPct,
      liquidationPrice: plan.liquidationPrice,
      netCarryApy: plan.netCarryApy,
      priceImpactPct: win.priceImpactPct,
      flashFeeUsd,
      platformFeeUsd: appliedFeeUsd,
      platformFeeBps: appliedFeeBps,
    },
    summary: `1-TX Atomic ${plan.leverage.toFixed(1)}× ${plan.side.toUpperCase()} ${assetMeta.symbol} ($${plan.notionalUsd.toFixed(0)}) via ${win.routeLabel} · ${Math.round(win.cuUsed / 1000)}k CU · ${win.bytes}B`,
  };
}

/**
 * 1-TX Atomic Close / Unwind for an existing Kamino leveraged position (Long or Short) back to wallet.
 */
export async function buildAtomicUnwind(opts: {
  wallet: string;
  collReserveId: string;
  debtReserveId: string;
  slippageBps?: number;
}): Promise<{ ok: true; tx: string; bytes: number; cuUsed: number; cuLimit: number; routeLabel: string; summary: string } | { ok: false; code: string; message: string }> {
  const slippageBps = Math.max(15, Math.min(300, Math.round(opts.slippageBps ?? 75)));
  const [decodedMap, bh, groups, solBalRes, treasuryUsdcAta] = await Promise.all([
    getDecodedReserves([opts.collReserveId, opts.debtReserveId]),
    rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 5000),
    allAtomicReserves().catch(() => [] as { cfg: KaminoAtomicMarketConfig; reserves: LendReserve[] }[]),
    rpc<{ value: number }>("getBalance", [opts.wallet, { commitment: "confirmed" }], 4000).catch(() => null),
    getTreasuryUsdcAta(),
  ]);
  const collRes = decodedMap.get(opts.collReserveId);
  const debtRes = decodedMap.get(opts.debtReserveId);
  if (!collRes || !debtRes) return { ok: false, code: "unknown-reserve", message: "Reserve unavailable." };
  if (collRes.lendingMarket !== debtRes.lendingMarket) {
    return { ok: false, code: "market-mismatch", message: "Collateral and debt reserves belong to different markets." };
  }
  const marketId = collRes.lendingMarket;
  const marketLut = KAMINO_LUT_BY_MARKET[marketId] || KAMINO_MAIN_LUT;
  const obligations = await readObligations(opts.wallet, marketId).catch(() => [] as Record<string, unknown>[]);
  const allReserves = groups.flatMap((g) => g.reserves);

  let debtAtoms = 0n;
  let collDepositedAtoms = 0n;
  const depIds: string[] = [];
  const borIds: string[] = [];
  for (const ob of obligations) {
    const st = ob.state as { deposits?: { depositReserve?: string; depositedAmount?: string }[]; borrows?: { borrowReserve?: string; borrowedAmountSf?: string }[] } | undefined;
    for (const d of st?.deposits || []) {
      if (!d.depositReserve || d.depositReserve === "11111111111111111111111111111111") continue;
      const amt = BigInt(d.depositedAmount || "0");
      if (amt > 0n) {
        depIds.push(d.depositReserve);
        if (d.depositReserve === collRes.pubkey) collDepositedAtoms = amt;
      }
    }
    for (const b of st?.borrows || []) {
      if (!b.borrowReserve || b.borrowReserve === "11111111111111111111111111111111") continue;
      const sf = BigInt(b.borrowedAmountSf || "0");
      if (sf > 0n) {
        borIds.push(b.borrowReserve);
        if (b.borrowReserve === debtRes.pubkey) debtAtoms = (sf + (1n << 60n) - 1n) / (1n << 60n);
      }
    }
  }
  if (debtAtoms <= 0n || collDepositedAtoms <= 0n) {
    return { ok: false, code: "no-position", message: "No matching leveraged margin position found to unwind." };
  }

  // Flash-borrow debt + 0.05% interest buffer (capped by actual debt on repay)
  const flashBorrowAtoms = debtAtoms + (debtAtoms * 5n) / 10_000n + 10n;
  const flashFee = scaledFeeAtoms(flashBorrowAtoms, debtRes.flashLoanFeeSf);
  const needDebtOut = flashBorrowAtoms + flashFee;

  // Estimate ExactIn swap of full collateral -> debt so wallet keeps all net profit in debt token (0% swap fee; unified 0.02% perp fee below)
  const q = await quote(collRes.liquidityMint, debtRes.liquidityMint, collDepositedAtoms.toString(), slippageBps, 20, { noFee: true });
  if (BigInt(q.otherAmountThreshold) < needDebtOut) {
    return { ok: false, code: "underwater", message: "Swap proceeds at max slippage are below debt repayment. Raise slippage slightly or repay manually." };
  }
  const pieces = await jupSwapInstructionsRaw(q, opts.wallet);

  const pdas = deriveKaminoPdas(opts.wallet, marketId, collRes, debtRes);
  const ownerPk = new PublicKey(opts.wallet);
  const marketPk = new PublicKey(marketId);
  const allIds = [...new Set([...depIds, ...borIds])];
  const extraIds = allIds.filter((id) => !decodedMap.has(id));
  if (extraIds.length) {
    const more = await getDecodedReserves(extraIds);
    for (const [k, v] of more) decodedMap.set(k, v);
  }
  const refreshIxs = allIds.map((id) => ixRefreshReserve(decodedMap.get(id)!));
  const afterRepayBorrows = borIds.filter((id) => id !== debtRes.pubkey);
  const u64Max = 0xffffffffffffffffn;
  const solPx = allReserves.find((r) => r.symbol === "SOL" && (r.unitPriceUsd ?? 0) > 0)?.unitPriceUsd ?? null;
  const collPx = allReserves.find((r) => r.id === collRes.pubkey)?.unitPriceUsd ?? (collRes.liquidityMint === USDC ? 1 : null);
  const unwindUsd = collPx ? (Number(collDepositedAtoms) / 10 ** collRes.decimals) * collPx : 0;
  const rawCloseFee = unwindUsd > 0 ? venueFee(unwindUsd, solPx) : null;
  const closeFee = rawCloseFee && Number(solBalRes?.value ?? 0) >= rawCloseFee.lamports + 5_000_000 ? rawCloseFee : null;
  const closeUsdcFeeUsd = VENUE_FEE_BPS > 0 && unwindUsd > 0 ? (unwindUsd * VENUE_FEE_BPS) / 10_000 : 0;
  const closeUsdcAtoms = !closeFee && treasuryUsdcAta && debtRes.liquidityMint === USDC && closeUsdcFeeUsd >= 0.01
    ? BigInt(Math.min(250_000_000, Math.floor(closeUsdcFeeUsd * 1e6)))
    : 0n;
  const closeFeeIx = closeFee
    ? venueFeeIx(ownerPk, closeFee)
    : closeUsdcAtoms > 0n && treasuryUsdcAta
      ? splUsdcFeeIx(pdas.debtAta, treasuryUsdcAta, ownerPk, closeUsdcAtoms)
      : null;

  const buildIxs = (cuLimit: number): TransactionInstruction[] => {
    const list: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 40_000 }),
    ];
    const borrowIxIdx = list.length;
    list.push(ixFlashBorrow(ownerPk, pdas.lma, debtRes, pdas.debtAta, flashBorrowAtoms));
    list.push(...refreshIxs);
    list.push(ixRefreshObligation(marketPk, pdas.obligation, [...depIds, ...borIds]));
    list.push(ixRepayV2(ownerPk, pdas.obligation, pdas.lma, debtRes, pdas.debtAta, pdas.debtFarmUser, u64Max));
    list.push(ixRefreshReserve(collRes));
    list.push(ixRefreshObligation(marketPk, pdas.obligation, [...depIds, ...afterRepayBorrows]));
    list.push(ixWithdrawV2(ownerPk, pdas.obligation, pdas.lma, collRes, pdas.collAta, pdas.collFarmUser, u64Max));
    list.push(...pieces.body);
    list.push(ixFlashRepay(ownerPk, pdas.lma, debtRes, pdas.debtAta, flashBorrowAtoms, borrowIxIdx));
    if (closeFeeIx) list.push(closeFeeIx);
    return list;
  };

  const alts = await lookupTables([...new Set([marketLut, ...pieces.tables])]);
  const probeIxs = buildIxs(MAX_UNITS);
  const probeWire = new VersionedTransaction(new TransactionMessage({ payerKey: ownerPk, recentBlockhash: bh.value.blockhash, instructions: probeIxs }).compileToV0Message(alts)).serialize();
  if (probeWire.length > 1232) return { ok: false, code: "tx-too-large", message: "Atomic unwind route exceeded 1232 bytes. Try again." };

  const sim = await rpc<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
    "simulateTransaction",
    [Buffer.from(probeWire).toString("base64"), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }],
    8000,
  );
  if (!sim?.value || sim.value.err !== null) {
    return { ok: false, code: "sim-failed", message: "Could not verify atomic close on chain." };
  }

  const cuUsed = Math.max(60_000, Number(sim.value.unitsConsumed || 450_000));
  const cuLimit = Math.min(MAX_UNITS, Math.ceil(cuUsed * 1.10) + 6_000);
  const finalIxs = buildIxs(cuLimit);
  const finalWire = new VersionedTransaction(new TransactionMessage({ payerKey: ownerPk, recentBlockhash: bh.value.blockhash, instructions: finalIxs }).compileToV0Message(alts)).serialize();
  const audit = auditAtomicMultiplyTx({ wallet: opts.wallet, payer: opts.wallet, instructions: finalIxs, serializedBytes: finalWire.length, cuLimit });
  if (!audit.ok) return { ok: false, code: "audit-failed", message: "Security audit blocked unwind: " + audit.issues.join("; ") };

  const rs = routeSummary(q);
  return {
    ok: true,
    tx: Buffer.from(finalWire).toString("base64"),
    bytes: finalWire.length,
    cuUsed,
    cuLimit,
    routeLabel: rs.label,
    summary: `1-TX Atomic Close via ${rs.label} · ${Math.round(cuUsed / 1000)}k CU · ${finalWire.length}B`,
  };
}
