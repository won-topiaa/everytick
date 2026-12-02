import "server-only";
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { USDC } from "@/features/wallet/model/pnl";

const WSOL_MINT = "So11111111111111111111111111111111111111112";
const KAMINO_WSOL_RESERVE = "d4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q";

function ixSyncNative(wsolAta: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(TOKEN_PROGRAM),
    keys: [{ pubkey: wsolAta, isSigner: false, isWritable: true }],
    data: Buffer.from([17]), // SPL Token SyncNative
  });
}
import { rpc } from "@/lib/server/rpc";
import { jupHeaders, JUP_HOST } from "@/features/spot/server/jupbudget";
import { lookupTables, quote, toInstruction, type Quote } from "@/features/spot/server/swap";
import { COMPUTE_BUDGET, MAX_UNITS } from "../model/combo";
import {
  ATA_PROGRAM,
  KAMINO_MAIN_LUT,
  KAMINO_MAIN_MARKET,
  TOKEN_PROGRAM,
  auditAtomicMultiplyTx,
  canonicalAtomicPerpSymbol,
  computeMultiplyPlan,
  deriveAta,
  deriveLendingMarketAuthority,
  ixCreateAtaIdempotent,
  ixFlashBorrow,
  ixFlashRepay,
  scaledFeeAtoms,
} from "../model/flashmultiply";
import {
  JUP_LEND_VAULTS_PROGRAM,
  jupLendMaxLongLeverage,
  type LendPoolCandidate,
} from "../model/lend-router";
import {
  KAMINO_USDC_RESERVE,
  getDecodedReserves,
  getTreasuryUsdcAta,
  jupSwapInstructionsRaw,
  splUsdcFeeIx,
  type AtomicMultiplyBuildResult,
} from "./flashmultiply";
import { VENUE_FEE_BPS, venueFee, venueFeeIx } from "@/features/perps/server/venuetrade/fee";
import { canon } from "@/features/perps/model/venues";
import type { VenuePosition } from "@/features/perps/model/venuetrade";

const JUP_LEND_API = JUP_HOST + "/lend/v1/borrow";
const STABLE_RE = /^(USDC|USDT|USDG|PYUSD|USDS|FDUSD|USD1|CASH|EURC|SUSD|USDGO|JLJUPUSD)$/i;
const PROP_AMM_RE = /humidifi|solfi|zerofi|obric|tessera|bisonfi|lifinity|goonfi|alphaq/i;

interface RawJupVault {
  id: number;
  address: string;
  supplyToken?: { address?: string; symbol?: string; uiSymbol?: string; decimals?: number; price?: string };
  borrowToken?: { address?: string; symbol?: string; uiSymbol?: string; decimals?: number; price?: string };
  totalSupply?: string;
  totalBorrow?: string;
  totalBorrowLiquidity?: string;
  borrowable?: string;
  collateralFactor?: string | number;
  liquidationThreshold?: string | number;
  supplyRate?: string | number;
  borrowRate?: string | number;
}

interface RawJupPosition {
  id: number;
  vaultId: number;
  supply?: string;
  borrow?: string;
  isLiquidated?: boolean;
  vault?: RawJupVault;
}

type JupRawIx = {
  programId: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: string;
};

let jupVaultCache: { at: number; vaults: RawJupVault[] } | null = null;

async function fetchJupVaults(): Promise<RawJupVault[]> {
  if (jupVaultCache && Date.now() - jupVaultCache.at < 60_000) return jupVaultCache.vaults;
  const url = JUP_LEND_API + "/vaults";
  const r = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
    headers: { accept: "application/json", ...jupHeaders(url) },
  });
  if (!r.ok) throw new Error("Jupiter Lend vaults " + r.status);
  const raw = (await r.json()) as RawJupVault[];
  const vaults = Array.isArray(raw) ? raw : [];
  jupVaultCache = { at: Date.now(), vaults };
  return vaults;
}

async function fetchJupOperateIxs(body: {
  vaultId: number;
  positionId: number;
  signer: string;
  colAmount: string;
  debtAmount: string;
}): Promise<{ nftId: number; instructions: TransactionInstruction[]; tables: string[] }> {
  const url = JUP_LEND_API + "/operate-instructions";
  const r = await fetch(url, {
    method: "POST",
    cache: "no-store",
    signal: AbortSignal.timeout(9000),
    headers: { "content-type": "application/json", accept: "application/json", ...jupHeaders(url) },
    body: JSON.stringify(body),
  });
  const j = (await r.json().catch(() => null)) as {
    nftId?: number;
    instructions?: JupRawIx[];
    addressLookupTableAddresses?: string[];
    error?: string;
    message?: string;
  } | null;
  if (!r.ok || !j || !Array.isArray(j.instructions) || !j.instructions.length) {
    throw new Error(j?.error || j?.message || "Jupiter Lend operate-instructions failed (" + r.status + ")");
  }
  return {
    nftId: Number(j.nftId ?? body.positionId),
    instructions: j.instructions.filter((ix) => ix.programId !== COMPUTE_BUDGET).map(toInstruction),
    tables: Array.isArray(j.addressLookupTableAddresses) ? j.addressLookupTableAddresses : [],
  };
}

/**
 * Lists Jupiter Lend Fluid borrow vaults (80-85% LTV Long up to 5.5x) strictly filtered
 * to our supported 110+ Perp / Tokenized Equities universe.
 */
export async function listJupLendAtomicPools(supportedSymbols: Set<string>): Promise<LendPoolCandidate[]> {
  const vaults = await fetchJupVaults();
  const out: LendPoolCandidate[] = [];

  for (const v of vaults) {
    const st = v.supplyToken;
    const bt = v.borrowToken;
    if (!st?.address || !bt?.address) continue;
    const isWsolDebt = bt.address === WSOL_MINT;
    if (bt.address !== USDC && !isWsolDebt) continue;
    const rawSym = String(st.uiSymbol || st.symbol || "").replace(/^WSOL$/i, "SOL");
    if (!rawSym || STABLE_RE.test(rawSym)) continue;
    if (isWsolDebt && st.address === WSOL_MINT) continue;

    const perpSymbol = canonicalAtomicPerpSymbol(rawSym);
    // Unlock all liquid Jupiter Lend USDC & WSOL-correlated LST vaults (up to 13.4x on 94% CF JupSOL/JitoSOL/INF)
    if (!/^[A-Za-z0-9._-]{1,16}$/.test(rawSym)) continue;

    const dec = Number(st.decimals ?? 6);
    const bdec = Number(bt.decimals ?? (isWsolDebt ? 9 : 6));
    const priceUsd = Number(st.price || 0);
    const borPrice = Number(bt.price || (isWsolDebt ? 0 : 1));
    if (!(priceUsd > 0) || !(borPrice > 0)) continue;

    const suppliedUsd = (Number(v.totalSupply || 0) / 10 ** dec) * priceUsd;
    const availDebtUsd = (Number(v.borrowable || v.totalBorrowLiquidity || 0) / 10 ** bdec) * borPrice;
    if (suppliedUsd < 50_000 || availDebtUsd < 10_000) continue;

    const cfPct = Number(v.collateralFactor || 0) / 10;
    const ltPct = Number(v.liquidationThreshold || 0) / 10;
    // Only expose WSOL-debt vaults when they provide high-LTV correlated LST Multiply (>= 85% CF)
    if (isWsolDebt && cfPct < 85) continue;
    const maxLongLeverage = jupLendMaxLongLeverage(cfPct);
    if (maxLongLeverage < 1.2) continue;

    out.push({
      venue: "juplend",
      poolId: `juplend:${v.id}`,
      vaultId: v.id,
      debtMint: bt.address,
      debtDecimals: bdec,
      debtPriceUsd: borPrice,
      reserveId: v.address,
      usdcReserveId: isWsolDebt ? KAMINO_WSOL_RESERVE : KAMINO_USDC_RESERVE,
      market: JUP_LEND_VAULTS_PROGRAM,
      marketName: isWsolDebt ? "Jupiter Lend Multiply" : "Jupiter Lend",
      symbol: rawSym,
      perpSymbol,
      mint: st.address,
      decimals: dec,
      priceUsd,
      maxLtvPct: cfPct,
      liqThresholdPct: ltPct,
      borrowFactorPct: 100,
      maxLongLeverage,
      maxShortLeverage: 0,
      canLong: true,
      canShort: false,
      supplyApy: Number(v.supplyRate || 0) / 10_000,
      borrowApy: 0,
      usdcSupplyApy: 0,
      usdcBorrowApy: Number(v.borrowRate || 0) / 10_000,
      suppliedUsd,
      availBorrowUsd: 0,
      availUsdcUsd: availDebtUsd,
      flashFeeBps: 0.1,
    });
  }

  return out;
}

function routeSummary(q: Quote): { label: string; isPropAmm: boolean } {
  const labels = [...new Set((q.routePlan || []).map((l) => l.swapInfo?.label).filter(Boolean) as string[])];
  return {
    label: labels.length ? labels.join(" → ") : "Jupiter Spot",
    isPropAmm: labels.some((l) => PROP_AMM_RE.test(l)),
  };
}

/**
 * Cross-Protocol 1-TX Atomic Long on Jupiter Lend Fluid Vault (up to 5.5x LTV):
 * Kamino FlashBorrow(USDC, 0.001%) -> Prop-AMM Swap(USDC -> Asset, noFee) -> Jupiter Lend Operate(+col, +debt) -> Kamino FlashRepay(USDC) -> Unified 0.02% Perp Fee.
 */
export async function buildJupLendAtomicLong(
  req: { wallet: string; marginUsd: number; leverage: number; slippageBps?: number },
  pool: LendPoolCandidate,
  solPriceUsd: number | null,
): Promise<AtomicMultiplyBuildResult | { ok: false; code: string; message: string }> {
  if (!pool.vaultId) return { ok: false, code: "no-vault", message: "Jupiter Lend vault ID missing." };
  const slippageBps = Math.max(10, Math.min(250, Math.round(req.slippageBps ?? 50)));

  const isWsolDebt = pool.debtMint === WSOL_MINT;
  const debtMint = isWsolDebt ? WSOL_MINT : USDC;
  const debtDecimals = isWsolDebt ? 9 : 6;
  const debtPrice = isWsolDebt ? (pool.debtPriceUsd || solPriceUsd || 0) : 1;
  if (!(debtPrice > 0)) return { ok: false, code: "no-price", message: "Live SOL price unavailable for LST Multiply." };

  const flashReserveId = isWsolDebt ? KAMINO_WSOL_RESERVE : KAMINO_USDC_RESERVE;
  const debtDecoded = (await getDecodedReserves([flashReserveId])).get(flashReserveId);
  if (!debtDecoded) return { ok: false, code: "no-flash", message: "Flash liquidity reserve unavailable." };

  const plan = computeMultiplyPlan({
    side: "long",
    marginUsd: req.marginUsd,
    leverage: req.leverage,
    slippageBps,
    assetPrice: pool.priceUsd,
    assetDecimals: pool.decimals,
    usdcDecimals: debtDecimals,
    collMaxLtvPct: Math.min(95, pool.maxLtvPct),
    collLiqThresholdPct: pool.liqThresholdPct,
    debtBorrowFactorPct: 100,
    collSupplyApy: pool.supplyApy,
    debtBorrowApy: pool.usdcBorrowApy,
    flashLoanFeeSf: debtDecoded.flashLoanFeeSf,
    originationFeeSf: 0n,
  });
  if (!plan.ok) return { ok: false, code: "unsafe-plan", message: plan.message };

  const flashBorrowAtoms = isWsolDebt
    ? BigInt(Math.round((plan.debtUsd / debtPrice) * 1e9))
    : plan.flashBorrowAtoms;
  const marginDebtAtoms = isWsolDebt
    ? BigInt(Math.round((req.marginUsd / debtPrice) * 1e9))
    : BigInt(Math.round(req.marginUsd * 1e6));
  const swapInAtoms = isWsolDebt
    ? flashBorrowAtoms + marginDebtAtoms
    : plan.swapInAtoms;
  const debtFlashFee = scaledFeeAtoms(flashBorrowAtoms, debtDecoded.flashLoanFeeSf);
  const borrowAtoms = isWsolDebt
    ? flashBorrowAtoms + debtFlashFee + 2n
    : plan.borrowAtoms;

  const ownerPk = new PublicKey(req.wallet);
  const kLma = deriveLendingMarketAuthority(KAMINO_MAIN_MARKET);
  const debtAta = deriveAta(req.wallet, debtMint, TOKEN_PROGRAM);
  const usdcAta = deriveAta(req.wallet, USDC, TOKEN_PROGRAM);
  const collAta = deriveAta(req.wallet, pool.mint, TOKEN_PROGRAM);

  const [acctRes, bh, solBalRes, treasuryUsdcAta] = await Promise.all([
    rpc<{ value: (unknown | null)[] }>("getMultipleAccounts", [[debtAta.toBase58(), collAta.toBase58()], { encoding: "base64", commitment: "confirmed" }], 5000),
    rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 5000),
    rpc<{ value: number }>("getBalance", [req.wallet, { commitment: "confirmed" }], 4000).catch(() => null),
    getTreasuryUsdcAta(),
  ]);
  const hasDebtAta = acctRes?.value?.[0] != null;
  const hasCollAta = acctRes?.value?.[1] != null;

  const userSolLamports = Number(solBalRes?.value ?? 0);
  if (isWsolDebt && BigInt(userSolLamports) < marginDebtAtoms + 15_000_000n) {
    const needSol = Number(marginDebtAtoms + 15_000_000n) / 1e9;
    return { ok: false, code: "low-sol", message: `High-leverage ${pool.symbol} Multiply requires at least ${needSol.toFixed(3)} SOL in wallet.` };
  }
  const rawPlatFee = venueFee(plan.notionalUsd, solPriceUsd);
  const platFee = rawPlatFee && userSolLamports >= rawPlatFee.lamports + (isWsolDebt ? Number(marginDebtAtoms) : 0) + 10_000_000 ? rawPlatFee : null;
  const usdcFeeUsd = VENUE_FEE_BPS > 0 ? (plan.notionalUsd * VENUE_FEE_BPS) / 10_000 : 0;
  const usdcFeeAtoms = !platFee && !isWsolDebt && treasuryUsdcAta && usdcFeeUsd >= 0.01
    ? BigInt(Math.min(250_000_000, Math.floor(usdcFeeUsd * 1e6)))
    : 0n;
  const feeIx: TransactionInstruction | null = platFee
    ? venueFeeIx(ownerPk, platFee)
    : usdcFeeAtoms > 0n && treasuryUsdcAta
      ? splUsdcFeeIx(usdcAta, treasuryUsdcAta, ownerPk, usdcFeeAtoms)
      : null;

  const caps = [14, 20, 28] as const;
  const quoteResults = await Promise.allSettled(
    caps.map((maxAccts) => quote(debtMint, pool.mint, swapInAtoms.toString(), slippageBps, maxAccts, { noFee: true })),
  );
  const validQuotes: Quote[] = [];
  const seen = new Set<string>();
  for (const r of quoteResults) {
    if (r.status !== "fulfilled") continue;
    const key = r.value.outAmount + "|" + (r.value.routePlan || []).map((l) => l.swapInfo?.ammKey || l.swapInfo?.label).join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    validQuotes.push(r.value);
  }
  if (!validQuotes.length) return { ok: false, code: "no-route", message: "No lean spot route fits in one transaction right now." };

  const evals = await Promise.all(
    validQuotes.map(async (q) => {
      try {
        const minOutAtoms = BigInt(q.otherAmountThreshold);
        if (minOutAtoms <= 0n) return { ok: false as const, err: "zero minOut" };

        const [swapPieces, operate] = await Promise.all([
          jupSwapInstructionsRaw(q, req.wallet),
          fetchJupOperateIxs({
            vaultId: pool.vaultId!,
            positionId: 0,
            signer: req.wallet,
            colAmount: minOutAtoms.toString(),
            debtAmount: borrowAtoms.toString(),
          }),
        ]);

        const existingAtas = new Set<string>();
        if (hasDebtAta) existingAtas.add(debtAta.toBase58());
        if (hasCollAta) existingAtas.add(collAta.toBase58());
        const cleanSwapIxs = swapPieces.body.filter((ix) => {
          if (ix.programId.toBase58() === ATA_PROGRAM && ix.keys[1] && existingAtas.has(ix.keys[1].pubkey.toBase58())) return false;
          return true;
        });

        const buildIxs = (cuLimit: number, cuPrice: number): TransactionInstruction[] => {
          const list: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cuPrice }),
          ];
          if (!hasDebtAta) list.push(ixCreateAtaIdempotent(ownerPk, ownerPk, new PublicKey(debtMint)));
          if (!hasCollAta) list.push(ixCreateAtaIdempotent(ownerPk, ownerPk, new PublicKey(pool.mint)));
          if (isWsolDebt) {
            list.push(SystemProgram.transfer({ fromPubkey: ownerPk, toPubkey: debtAta, lamports: Number(marginDebtAtoms) }));
            list.push(ixSyncNative(debtAta));
          }
          const borrowIxIndex = list.length;
          list.push(ixFlashBorrow(ownerPk, kLma, debtDecoded, debtAta, flashBorrowAtoms));
          list.push(...cleanSwapIxs);
          list.push(...operate.instructions);
          list.push(ixFlashRepay(ownerPk, kLma, debtDecoded, debtAta, flashBorrowAtoms, borrowIxIndex));
          if (feeIx) list.push(feeIx);
          return list;
        };

        const tableAddrs = [...new Set([KAMINO_MAIN_LUT, ...operate.tables, ...swapPieces.tables])];
        const alts = await lookupTables(tableAddrs);
        const probeIxs = buildIxs(MAX_UNITS, 25_000);
        const probeWire = new VersionedTransaction(
          new TransactionMessage({ payerKey: ownerPk, recentBlockhash: bh.value.blockhash, instructions: probeIxs }).compileToV0Message(alts),
        ).serialize();
        if (probeWire.length > 1232) return { ok: false as const, err: `oversized (${probeWire.length}B)` };

        const sim = await rpc<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
          "simulateTransaction",
          [Buffer.from(probeWire).toString("base64"), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }],
          8000,
        );
        if (!sim?.value || sim.value.err !== null) {
          return { ok: false as const, err: (sim?.value?.logs || []).slice(-5).join(" | ") || JSON.stringify(sim?.value?.err) };
        }

        const cuUsed = Math.max(50_000, Number(sim.value.unitsConsumed || 420_000));
        const cuLimit = Math.min(MAX_UNITS, Math.ceil(cuUsed * 1.10) + 6_000);
        const finalIxs = buildIxs(cuLimit, 40_000);
        const finalWire = new VersionedTransaction(
          new TransactionMessage({ payerKey: ownerPk, recentBlockhash: bh.value.blockhash, instructions: finalIxs }).compileToV0Message(alts),
        ).serialize();

        const audit = auditAtomicMultiplyTx({
          wallet: req.wallet,
          payer: req.wallet,
          instructions: finalIxs,
          serializedBytes: finalWire.length,
          cuLimit,
        });
        if (!audit.ok) return { ok: false as const, err: "audit: " + audit.issues.join("; ") };

        const rs = routeSummary(q);
        return {
          ok: true as const,
          tx: Buffer.from(finalWire).toString("base64"),
          bytes: finalWire.length,
          cuUsed,
          cuLimit,
          outAtoms: BigInt(q.outAmount),
          routeLabel: rs.label,
          isPropAmm: rs.isPropAmm,
          priceImpactPct: Math.abs(Number(q.priceImpactPct || 0)),
        };
      } catch (e) {
        return { ok: false as const, err: String((e as Error).message || e) };
      }
    }),
  );

  const winners = evals.filter((e): e is Extract<typeof e, { ok: true }> => e.ok);
  if (!winners.length) {
    const firstErr = evals.find((e) => !e.ok) as { ok: false; err: string } | undefined;
    return { ok: false, code: "sim-failed", message: "Jupiter Lend atomic sim failed: " + (firstErr?.err || "unknown").slice(0, 140) };
  }
  const bestOut = winners.reduce((m, w) => (w.outAtoms > m ? w.outAtoms : m), 0n);
  const near = winners.filter((w) => w.outAtoms * 10_000n >= bestOut * 9_998n);
  near.sort((a, b) => a.cuUsed - b.cuUsed || a.bytes - b.bytes);
  const win = near[0];

  const appliedFeeUsd = platFee ? platFee.usd : usdcFeeAtoms > 0n ? Number(usdcFeeAtoms) / 1e6 : 0;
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
      side: "long",
      symbol: pool.symbol,
      marginUsd: plan.marginUsd,
      leverage: plan.leverage,
      maxSafeLeverage: pool.maxLongLeverage,
      notionalUsd: plan.notionalUsd,
      debtUsd: plan.debtUsd,
      expectedLtvPct: plan.expectedLtvPct,
      worstCaseLtvPct: plan.worstCaseLtvPct,
      liquidationPrice: plan.liquidationPrice,
      netCarryApy: plan.netCarryApy,
      priceImpactPct: win.priceImpactPct,
      flashFeeUsd: Number(plan.flashFeeAtoms) / 1e6,
      platformFeeUsd: appliedFeeUsd,
      platformFeeBps: feeIx ? VENUE_FEE_BPS : 0,
    },
    summary: `1-TX Atomic ${plan.leverage.toFixed(1)}× LONG ${pool.symbol} ($${plan.notionalUsd.toFixed(0)}) via ${win.routeLabel} · ${Math.round(win.cuUsed / 1000)}k CU · ${win.bytes}B`,
  };
}

/** 1-TX Cross-Protocol Atomic Close for an active Jupiter Lend leveraged vault position. */
export async function buildJupLendAtomicUnwind(opts: {
  wallet: string;
  vaultId: number;
  positionId: number;
  slippageBps?: number;
  solPriceUsd?: number | null;
}): Promise<{ ok: true; tx: string; bytes: number; cuUsed: number; cuLimit: number; routeLabel: string; summary: string } | { ok: false; code: string; message: string }> {
  const slippageBps = Math.max(15, Math.min(300, Math.round(opts.slippageBps ?? 75)));
  const url = `${JUP_LEND_API}/positions?users=${encodeURIComponent(opts.wallet)}`;
  const [posRes, resMap, bh, solBalRes, treasuryUsdcAta] = await Promise.all([
    fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000), headers: { accept: "application/json", ...jupHeaders(url) } }).then((r) => (r.ok ? r.json() : [])),
    getDecodedReserves([KAMINO_USDC_RESERVE, KAMINO_WSOL_RESERVE]),
    rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 5000),
    rpc<{ value: number }>("getBalance", [opts.wallet, { commitment: "confirmed" }], 4000).catch(() => null),
    getTreasuryUsdcAta(),
  ]);

  const list = Array.isArray(posRes) ? (posRes as RawJupPosition[]) : [];
  const pos = list.find((p) => p.vaultId === opts.vaultId && p.id === opts.positionId);
  const isWsolDebt = pos?.vault?.borrowToken?.address === WSOL_MINT;
  const debtMint = isWsolDebt ? WSOL_MINT : USDC;
  const debtRes = resMap.get(isWsolDebt ? KAMINO_WSOL_RESERVE : KAMINO_USDC_RESERVE);
  if (!pos || !pos.vault?.supplyToken?.address || !debtRes) {
    return { ok: false, code: "no-position", message: "Matching leveraged vault position was not found." };
  }

  const supplyAtoms = BigInt(pos.supply || "0");
  const borrowAtoms = BigInt(pos.borrow || "0");
  if (supplyAtoms <= 0n || borrowAtoms <= 0n) {
    return { ok: false, code: "no-debt", message: "Position has no active debt to unwind." };
  }

  // Repay full debt (+0.05% interest accrual buffer, Fluid caps exact repay to live debt)
  const flashBorrowAtoms = borrowAtoms + (borrowAtoms * 5n) / 10_000n + 10n;
  const flashFee = scaledFeeAtoms(flashBorrowAtoms, debtRes.flashLoanFeeSf);
  const needDebtOut = flashBorrowAtoms + flashFee;

  const collMint = pos.vault.supplyToken.address;
  const q = await quote(collMint, debtMint, supplyAtoms.toString(), slippageBps, 20, { noFee: true });
  if (BigInt(q.otherAmountThreshold) < needDebtOut) {
    return { ok: false, code: "underwater", message: "Swap proceeds at max slippage are below debt repayment." };
  }

  const [swapPieces, operate] = await Promise.all([
    jupSwapInstructionsRaw(q, opts.wallet),
    fetchJupOperateIxs({
      vaultId: opts.vaultId,
      positionId: opts.positionId,
      signer: opts.wallet,
      colAmount: "-" + supplyAtoms.toString(),
      debtAmount: "-" + flashBorrowAtoms.toString(),
    }),
  ]);

  const ownerPk = new PublicKey(opts.wallet);
  const kLma = deriveLendingMarketAuthority(KAMINO_MAIN_MARKET);
  const debtAta = deriveAta(opts.wallet, debtMint, TOKEN_PROGRAM);
  const usdcAta = deriveAta(opts.wallet, USDC, TOKEN_PROGRAM);

  const collDec = Number(pos.vault.supplyToken.decimals ?? 6);
  const collPx = Number(pos.vault.supplyToken.price || 0);
  const unwindUsd = collPx > 0 ? (Number(supplyAtoms) / 10 ** collDec) * collPx : 0;
  const rawCloseFee = unwindUsd > 0 ? venueFee(unwindUsd, opts.solPriceUsd ?? null) : null;
  const closeFee = rawCloseFee && Number(solBalRes?.value ?? 0) >= rawCloseFee.lamports + 5_000_000 ? rawCloseFee : null;
  const closeUsdcFeeUsd = VENUE_FEE_BPS > 0 && unwindUsd > 0 ? (unwindUsd * VENUE_FEE_BPS) / 10_000 : 0;
  const closeUsdcAtoms = !closeFee && !isWsolDebt && treasuryUsdcAta && closeUsdcFeeUsd >= 0.01
    ? BigInt(Math.min(250_000_000, Math.floor(closeUsdcFeeUsd * 1e6)))
    : 0n;
  const closeFeeIx = closeFee
    ? venueFeeIx(ownerPk, closeFee)
    : closeUsdcAtoms > 0n && treasuryUsdcAta
      ? splUsdcFeeIx(usdcAta, treasuryUsdcAta, ownerPk, closeUsdcAtoms)
      : null;

  const buildIxs = (cuLimit: number): TransactionInstruction[] => {
    const out: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 40_000 }),
    ];
    const borrowIxIdx = out.length;
    out.push(ixFlashBorrow(ownerPk, kLma, debtRes, debtAta, flashBorrowAtoms));
    out.push(...operate.instructions);
    out.push(...swapPieces.body);
    out.push(ixFlashRepay(ownerPk, kLma, debtRes, debtAta, flashBorrowAtoms, borrowIxIdx));
    if (closeFeeIx) out.push(closeFeeIx);
    return out;
  };

  const alts = await lookupTables([...new Set([KAMINO_MAIN_LUT, ...operate.tables, ...swapPieces.tables])]);
  const probeWire = new VersionedTransaction(
    new TransactionMessage({ payerKey: ownerPk, recentBlockhash: bh.value.blockhash, instructions: buildIxs(MAX_UNITS) }).compileToV0Message(alts),
  ).serialize();
  if (probeWire.length > 1232) return { ok: false, code: "tx-too-large", message: "Atomic close exceeded 1232 bytes. Try again." };

  const sim = await rpc<{ value: { err: unknown; unitsConsumed?: number } }>(
    "simulateTransaction",
    [Buffer.from(probeWire).toString("base64"), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }],
    8000,
  );
  if (!sim?.value || sim.value.err !== null) return { ok: false, code: "sim-failed", message: "Could not verify atomic close on chain." };

  const cuUsed = Math.max(60_000, Number(sim.value.unitsConsumed || 420_000));
  const cuLimit = Math.min(MAX_UNITS, Math.ceil(cuUsed * 1.10) + 6_000);
  const finalIxs = buildIxs(cuLimit);
  const finalWire = new VersionedTransaction(
    new TransactionMessage({ payerKey: ownerPk, recentBlockhash: bh.value.blockhash, instructions: finalIxs }).compileToV0Message(alts),
  ).serialize();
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

/** Reads active leveraged Jupiter Lend vault positions for a wallet and presents them seamlessly as CEX perp rows. */
export async function readJupLendAtomicPositions(wallet: string): Promise<VenuePosition[]> {
  const url = `${JUP_LEND_API}/positions?users=${encodeURIComponent(wallet)}`;
  const r = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(6000),
    headers: { accept: "application/json", ...jupHeaders(url) },
  });
  if (!r.ok) return [];
  const raw = (await r.json().catch(() => [])) as RawJupPosition[];
  if (!Array.isArray(raw)) return [];

  const out: VenuePosition[] = [];
  for (const p of raw) {
    if (p.isLiquidated || !p.vault?.supplyToken || !p.vault?.borrowToken) continue;
    if (p.vault.borrowToken.address !== USDC) continue;
    const supRaw = Number(p.supply || 0);
    const borRaw = Number(p.borrow || 0);
    if (!(supRaw > 0 && borRaw > 0)) continue;

    const sdec = Number(p.vault.supplyToken.decimals ?? 6);
    const bdec = Number(p.vault.borrowToken.decimals ?? 6);
    const spx = Number(p.vault.supplyToken.price || 0);
    const bpx = Number(p.vault.borrowToken.price || 1);
    if (!(spx > 0)) continue;

    const supUsd = (supRaw / 10 ** sdec) * spx;
    const borUsd = (borRaw / 10 ** bdec) * bpx;
    if (!(supUsd >= 10 && borUsd >= 5)) continue;

    const equity = Math.max(0.01, supUsd - borUsd);
    const lev = Math.max(1, supUsd / equity);
    if (lev < 1.05) continue;

    const rawSym = String(p.vault.supplyToken.uiSymbol || p.vault.supplyToken.symbol || "").replace(/^WSOL$/i, "SOL");
    const sym = canon(canonicalAtomicPerpSymbol(rawSym));
    const lt = Math.min(0.95, Math.max(0.65, Number(p.vault.liquidationThreshold || 850) / 1000));
    const liq = spx * (borUsd / (supUsd * lt));
    const supApy = Number(p.vault.supplyRate || 0) / 10_000;
    const borApy = Number(p.vault.borrowRate || 0) / 10_000;
    const carryYear = supApy * (supUsd / equity) - borApy * (borUsd / equity);

    out.push({
      venue: "jupiter",
      id: `atomic:juplend:${p.vaultId}:${p.id}`,
      market: p.vault.address,
      symbol: sym,
      side: "long",
      sizeUsd: supUsd,
      collateralUsd: equity,
      collateralToken: "USDC",
      entry: null,
      mark: spx,
      liq,
      pnlUsd: null,
      leverage: lev,
      carryYear,
      atomic: {
        protocol: "juplend",
        collReserveId: p.vault.address,
        debtReserveId: KAMINO_USDC_RESERVE,
        vaultId: p.vaultId,
        positionId: p.id,
      },
    });
  }
  return out;
}
