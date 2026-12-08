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
import { lookupTables, quote, type Quote } from "@/features/spot/server/swap";
import { MAX_UNITS } from "../model/combo";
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
  SAVE_MAIN_MARKET,
  SAVE_OBLIGATION_SPACE,
  decodeSaveObligation,
  deriveSaveObligation,
  ixSaveBorrow,
  ixSaveCreateObligationAccount,
  ixSaveDepositAndCollateral,
  ixSaveInitObligation,
  ixSaveRefreshObligation,
  ixSaveRefreshReserve,
  ixSaveRepay,
  ixSaveWithdrawAndRedeem,
  saveMaxLeverage,
  type LendPoolCandidate,
  type SaveReserveKeys,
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

const SAVE_API = "https://api.save.finance/v1";
const UA = "everytick/1.0 (+https://everytick.xyz)";
const PROP_AMM_RE = /humidifi|solfi|zerofi|obric|tessera|bisonfi|lifinity|goonfi|alphaq/i;

// Known deep Save Main Pool reserves matching our 110+ Perp universe + Kamino flashloan reserves for 1-TX atomic Short/Long.
const SAVE_FLASH_RESERVE_BY_MINT: Record<string, string> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: KAMINO_USDC_RESERVE,
  So11111111111111111111111111111111111111112: "d4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q",
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: "37Jk2zkz23vkAYBT66HM2gaqJuNg2nYLsCreQAVt5MWK",
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": "febGYTnFX4GbSGoFHFeJXUHgNaK53fB23uDins9Jp1E",
};

const SAVE_TRACKED_RESERVES: readonly (SaveReserveKeys & { symbol: string })[] = [
  {
    symbol: "USDC",
    address: "BgxfHJDzm44T7XG68MYKx7YisTjZu73tVovyZSjJMpmw",
    mint: USDC,
    decimals: 6,
    collateralMintAddress: "993dVFL2uXWYeoXuEBFXR4BijeXdTv4s6BzsCjJZuwqk",
    collateralSupplyAddress: "UtRy8gcEu9fCkDuUrU8EmC7Uc6FZy5NCwttzG7i6nkw",
    liquidityAddress: "8SheGtsopRUDzdiD6v6BR9a6bqZ9QwywYQY99Fp5meNf",
    liquidityFeeReceiverAddress: "5Gdxn4yquneifE6uk9tK8X4CqHfWKjW2BvYU25hAykwP",
    pythOracle: "Dpw1EAVrSB1ibxiDQyTAW6Zip3J4Btk2x4SgApQCeFbX",
    switchboardOracle: "nu11111111111111111111111111111111111111111",
  },
  {
    symbol: "SOL",
    address: "8PbodeaosQP19SjYFx855UMqWxH2HynZLdBXmsrbac36",
    mint: "So11111111111111111111111111111111111111112",
    decimals: 9,
    collateralMintAddress: "5h6ssFpeDeRbzsEHDbTQNH7nVGgsKrZydxdSTnLm6QdV",
    collateralSupplyAddress: "B1ATuYXNkacjjJS78MAmqu8Lu8PvEPt51u4oBasH1m1g",
    liquidityAddress: "8UviNr47S8eL6J3WfDxMRa3hvLta1VDJwNWqsDgtN3Cv",
    liquidityFeeReceiverAddress: "5wo1tFpi4HaVKnemqaXeQnBEpezrJXcXvuztYaPhvgC7",
    pythOracle: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE",
    switchboardOracle: "GvDMxPzN1sCj7L26YDK2HnMRXEQmQ2aemov8YBtPS7vR",
  },
  {
    symbol: "cbBTC",
    address: "Ag7UiqS5kqcsjNFWQfeUAiEXo27auFvdwLVJQwzYCBkZ",
    mint: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
    decimals: 8,
    collateralMintAddress: "5unMtvRrfgu8ofLancHyYKWQrqsd7vZqVu8RquGceM6X",
    collateralSupplyAddress: "GBCwpu8ZaYZ7tuweED5GCNEbokr5xNhJt1Gk1gSkwJcy",
    liquidityAddress: "GMzFQtWWUL7z4e2HGBx3Y5LbnH69WuENfH9mqnm6mG5h",
    liquidityFeeReceiverAddress: "8PpJTx7YbcC8YYvv6n1qdxgSRcQgQD5SrWmDdjhPBFp1",
    pythOracle: "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo",
    switchboardOracle: "nu11111111111111111111111111111111111111111",
  },
  {
    symbol: "ETH",
    address: "CPDiKagfozERtJ33p7HHhEfJERjvfk1VAjMXAFLrvrKP",
    mint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
    decimals: 8,
    collateralMintAddress: "FbKvdbx5h6F86h1pZuEqv7FxwmsVhJ88cDuSqHvLm6Xf",
    collateralSupplyAddress: "BtGoQiwEWUZQfNaxSxzBgRikfT1rx3hSkzjQEWvktEMe",
    liquidityAddress: "8HAaZSiCbVqrLDQHxg3yey8JWuGbeyC2tNTEmzgmt4C4",
    liquidityFeeReceiverAddress: "86FvZEpX1y6pK5E6JPLbhoBvp6P2n1givZiikFGgi6Lj",
    pythOracle: "42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC",
    switchboardOracle: "HNStfhaLnqwF2ZtJUizaA9uHDAVB976r2AgTUx9LrdEo",
  },
];

export const SAVE_USDC_RESERVE = SAVE_TRACKED_RESERVES[0];

interface SaveReserveMetrics {
  keys: SaveReserveKeys & { symbol: string };
  priceUsd: number;
  availUsd: number;
  borrowedUsd: number;
  ltvPct: number;
  liqThresholdPct: number;
  borrowWeightPct: number;
  borrowDisabled: boolean;
  supplyApy: number;
  borrowApy: number;
}

let saveCache: { at: number; map: Map<string, SaveReserveMetrics> } | null = null;

async function fetchSaveMetrics(): Promise<Map<string, SaveReserveMetrics>> {
  if (saveCache && Date.now() - saveCache.at < 60_000) return saveCache.map;
  const ids = SAVE_TRACKED_RESERVES.map((r) => r.address).join(",");
  const r = await fetch(`${SAVE_API}/reserves/?ids=${ids}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
    headers: { accept: "application/json", "user-agent": UA },
  });
  if (!r.ok) throw new Error("Save reserves " + r.status);
  const j = (await r.json()) as { results?: Record<string, unknown>[] };
  const map = new Map<string, SaveReserveMetrics>();

  for (const item of j.results || []) {
    const res = item.reserve as { liquidity?: Record<string, unknown>; config?: Record<string, unknown> } | undefined;
    const rates = item.rates as { supplyInterest?: string | number; borrowInterest?: string | number } | undefined;
    const mint = String(res?.liquidity?.mintPubkey || "");
    const keys = SAVE_TRACKED_RESERVES.find((t) => t.mint === mint);
    if (!keys || !res?.liquidity || !res?.config) continue;

    const priceUsd = Number(res.liquidity.marketPrice || 0) / 1e18;
    const availAtoms = Number(res.liquidity.availableAmount || 0);
    const borAtoms = Number(res.liquidity.borrowedAmountWads || 0) / 1e18;
    const availUsd = (availAtoms / 10 ** keys.decimals) * priceUsd;
    const borrowedUsd = (borAtoms / 10 ** keys.decimals) * priceUsd;
    const rawBw = Number(res.config.addedBorrowWeightBPS || 0);
    const borrowDisabled = rawBw > 1e15;
    const borrowWeightPct = borrowDisabled ? 9999 : 100 + rawBw / 100;
    const ltvPct = Number(res.config.loanToValueRatio || 0);
    const liqThresholdPct = Number(res.config.liquidationThreshold || ltvPct + 5);

    map.set(keys.address, {
      keys,
      priceUsd,
      availUsd,
      borrowedUsd,
      ltvPct,
      liqThresholdPct,
      borrowWeightPct,
      borrowDisabled,
      supplyApy: Number(rates?.supplyInterest || 0) / 100,
      borrowApy: Number(rates?.borrowInterest || 0) / 100,
    });
  }
  saveCache = { at: Date.now(), map };
  return map;
}

/**
 * Lists Save (Solend) Main Pool atomic pools (100% borrowWeight -> up to 1.8x Short on SOL/cbBTC/ETH,
 * cheaper SOL borrow APY than Kamino), strictly filtered to our 110+ Perp universe.
 */
export async function listSaveAtomicPools(supportedSymbols: Set<string>): Promise<LendPoolCandidate[]> {
  const map = await fetchSaveMetrics();
  const usdc = map.get(SAVE_USDC_RESERVE.address);
  if (!usdc || usdc.availUsd < 50_000) return [];

  const out: LendPoolCandidate[] = [];
  for (const m of map.values()) {
    if (m.keys.mint === USDC || !(m.priceUsd > 0)) continue;
    const perpSymbol = canonicalAtomicPerpSymbol(m.keys.symbol);
    if (!supportedSymbols.has(m.keys.symbol.toUpperCase()) && !supportedSymbols.has(perpSymbol)) continue;

    const canLong = m.ltvPct >= 30 && usdc.availUsd >= 25_000;
    const canShort = !m.borrowDisabled && usdc.ltvPct >= 50 && m.availUsd >= 25_000;
    const maxLongLeverage = canLong ? saveMaxLeverage(m.ltvPct, "long", 100) : 0;
    const maxShortLeverage = canShort ? saveMaxLeverage(usdc.ltvPct, "short", m.borrowWeightPct) : 0;
    if (maxLongLeverage < 1.2 && maxShortLeverage < 1.2) continue;

    out.push({
      venue: "save",
      poolId: `save:${m.keys.address}`,
      reserveId: m.keys.address,
      usdcReserveId: SAVE_USDC_RESERVE.address,
      market: SAVE_MAIN_MARKET,
      marketName: "Save Main",
      symbol: m.keys.symbol,
      perpSymbol,
      mint: m.keys.mint,
      decimals: m.keys.decimals,
      priceUsd: m.priceUsd,
      maxLtvPct: m.ltvPct,
      liqThresholdPct: m.liqThresholdPct,
      borrowFactorPct: m.borrowWeightPct,
      maxLongLeverage,
      maxShortLeverage,
      canLong: canLong && maxLongLeverage >= 1.2,
      canShort: canShort && maxShortLeverage >= 1.2,
      supplyApy: m.supplyApy,
      borrowApy: m.borrowApy,
      usdcSupplyApy: usdc.supplyApy,
      usdcBorrowApy: usdc.borrowApy,
      suppliedUsd: m.availUsd + m.borrowedUsd,
      availBorrowUsd: m.availUsd,
      availUsdcUsd: usdc.availUsd,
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
 * Cross-Protocol 1-TX Atomic Short or Long on Save (Solend) Main Pool (100% borrowWeight -> 1.8x Short):
 * Kamino FlashBorrow(debt) -> Prop-AMM Swap(noFee) -> Save Refresh/Init/Deposit/Borrow -> Kamino FlashRepay(debt) -> Unified 0.02% Perp Fee.
 */
export async function buildSaveAtomicPosition(
  req: { wallet: string; side: "long" | "short"; marginUsd: number; leverage: number; slippageBps?: number },
  pool: LendPoolCandidate,
): Promise<AtomicMultiplyBuildResult | { ok: false; code: string; message: string }> {
  const slippageBps = Math.max(10, Math.min(250, Math.round(req.slippageBps ?? 50)));
  const saveMap = await fetchSaveMetrics();
  const assetM = saveMap.get(pool.reserveId);
  const usdcM = saveMap.get(SAVE_USDC_RESERVE.address);
  if (!assetM || !usdcM) return { ok: false, code: "unknown-market", message: "Save reserve unavailable." };

  const isLong = req.side === "long";
  const collM = isLong ? assetM : usdcM;
  const debtM = isLong ? usdcM : assetM;
  const flashKaminoReserveId = SAVE_FLASH_RESERVE_BY_MINT[debtM.keys.mint];
  if (!flashKaminoReserveId) return { ok: false, code: "no-flash", message: "Flash liquidity unavailable for this debt asset." };

  const decodedFlashMap = await getDecodedReserves([flashKaminoReserveId]);
  const flashRes = decodedFlashMap.get(flashKaminoReserveId);
  if (!flashRes) return { ok: false, code: "no-flash", message: "Flash reserve decode failed." };

  const plan = computeMultiplyPlan({
    side: req.side,
    marginUsd: req.marginUsd,
    leverage: req.leverage,
    slippageBps,
    assetPrice: assetM.priceUsd,
    assetDecimals: assetM.keys.decimals,
    usdcDecimals: 6,
    collMaxLtvPct: collM.ltvPct,
    collLiqThresholdPct: collM.liqThresholdPct,
    debtBorrowFactorPct: isLong ? 100 : debtM.borrowWeightPct,
    collSupplyApy: collM.supplyApy,
    debtBorrowApy: debtM.borrowApy,
    flashLoanFeeSf: flashRes.flashLoanFeeSf,
    originationFeeSf: 0n,
  });
  if (!plan.ok) return { ok: false, code: "unsafe-plan", message: plan.message };

  const ownerPk = new PublicKey(req.wallet);
  const obligationPk = await deriveSaveObligation(req.wallet);
  const kLma = deriveLendingMarketAuthority(KAMINO_MAIN_MARKET);
  const collLiqAta = deriveAta(req.wallet, collM.keys.mint, TOKEN_PROGRAM);
  const debtLiqAta = deriveAta(req.wallet, debtM.keys.mint, TOKEN_PROGRAM);
  const collCTokenAta = deriveAta(req.wallet, collM.keys.collateralMintAddress, TOKEN_PROGRAM);

  const [acctRes, bh, solBalRes, rentLamports, treasuryUsdcAta] = await Promise.all([
    rpc<{ value: ({ data: [string, string] } | null)[] }>(
      "getMultipleAccounts",
      [[obligationPk.toBase58(), collLiqAta.toBase58(), debtLiqAta.toBase58(), collCTokenAta.toBase58()], { encoding: "base64", commitment: "confirmed" }],
      5000,
    ),
    rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 5000),
    rpc<{ value: number }>("getBalance", [req.wallet, { commitment: "confirmed" }], 4000).catch(() => null),
    rpc<number>("getMinimumBalanceForRentExemption", [SAVE_OBLIGATION_SPACE], 4000).catch(() => 9_938_880),
    getTreasuryUsdcAta(),
  ]);

  const obAcc = acctRes?.value?.[0];
  const hasObligation = obAcc != null;
  const hasCollLiqAta = acctRes?.value?.[1] != null;
  const hasDebtLiqAta = acctRes?.value?.[2] != null;
  const hasCollCTokenAta = acctRes?.value?.[3] != null;

  const existingDepReserves: string[] = [];
  const existingBorReserves: string[] = [];
  if (obAcc?.data?.[0]) {
    const decodedOb = decodeSaveObligation(Buffer.from(obAcc.data[0], "base64"));
    if (decodedOb) {
      for (const d of decodedOb.deposits) existingDepReserves.push(d.reserve);
      for (const b of decodedOb.borrows) existingBorReserves.push(b.reserve);
    }
  }

  const solPx = saveMap.get(SAVE_TRACKED_RESERVES[1].address)?.priceUsd ?? null;
  const userSolLamports = Number(solBalRes?.value ?? 0);
  const rawPlatFee = venueFee(plan.notionalUsd, solPx);
  const minSolReserve = hasObligation ? 6_000_000 : 18_000_000;
  const platFee = rawPlatFee && userSolLamports >= rawPlatFee.lamports + minSolReserve ? rawPlatFee : null;
  const usdcFeeUsd = VENUE_FEE_BPS > 0 ? (plan.notionalUsd * VENUE_FEE_BPS) / 10_000 : 0;
  const usdcFeeAtoms = !platFee && treasuryUsdcAta && usdcFeeUsd >= 0.01
    ? BigInt(Math.min(250_000_000, Math.floor(usdcFeeUsd * 1e6)))
    : 0n;
  const userUsdcAta = isLong ? debtLiqAta : collLiqAta;
  const feeIx: TransactionInstruction | null = platFee
    ? venueFeeIx(ownerPk, platFee)
    : usdcFeeAtoms > 0n && treasuryUsdcAta
      ? splUsdcFeeIx(userUsdcAta, treasuryUsdcAta, ownerPk, usdcFeeAtoms)
      : null;

  const swapInMint = isLong ? USDC : assetM.keys.mint;
  const swapOutMint = isLong ? assetM.keys.mint : USDC;
  const caps = [14, 20, 28] as const;
  const quoteResults = await Promise.allSettled(
    caps.map((maxAccts) => quote(swapInMint, swapOutMint, plan.swapInAtoms.toString(), slippageBps, maxAccts, { noFee: true })),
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
  if (!validQuotes.length) return { ok: false, code: "no-route", message: "No lean spot route fits in one transaction." };

  const postDepReserves = existingDepReserves.includes(collM.keys.address)
    ? existingDepReserves
    : [...existingDepReserves, collM.keys.address];
  const refreshReserveList = [...new Set([...existingDepReserves, ...existingBorReserves, collM.keys.address, debtM.keys.address])];
  const refreshReserveIxs = refreshReserveList
    .map((addr) => saveMap.get(addr)?.keys)
    .filter((k): k is SaveReserveKeys & { symbol: string } => !!k)
    .map(ixSaveRefreshReserve);

  const evals = await Promise.all(
    validQuotes.map(async (q) => {
      try {
        const pieces = await jupSwapInstructionsRaw(q, req.wallet);
        const minOutAtoms = BigInt(q.otherAmountThreshold);
        if (minOutAtoms <= 0n) return { ok: false as const, err: "zero minOut" };

        const marginUsdcAtoms = BigInt(Math.round(req.marginUsd * 1e6));
        const depositAtoms = isLong ? minOutAtoms : marginUsdcAtoms + minOutAtoms;

        const existingAtas = new Set<string>();
        if (hasCollLiqAta) existingAtas.add(collLiqAta.toBase58());
        if (hasDebtLiqAta) existingAtas.add(debtLiqAta.toBase58());
        const cleanSwapIxs = pieces.body.filter((ix) => {
          if (ix.programId.toBase58() === ATA_PROGRAM && ix.keys[1] && existingAtas.has(ix.keys[1].pubkey.toBase58())) return false;
          return true;
        });

        const buildIxs = (cuLimit: number, cuPrice: number): TransactionInstruction[] => {
          const list: TransactionInstruction[] = [
            ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
            ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cuPrice }),
          ];
          if (!hasCollLiqAta) list.push(ixCreateAtaIdempotent(ownerPk, ownerPk, new PublicKey(collM.keys.mint)));
          if (!hasDebtLiqAta) list.push(ixCreateAtaIdempotent(ownerPk, ownerPk, new PublicKey(debtM.keys.mint)));
          if (!hasCollCTokenAta) list.push(ixCreateAtaIdempotent(ownerPk, ownerPk, new PublicKey(collM.keys.collateralMintAddress)));
          if (!hasObligation) {
            list.push(ixSaveCreateObligationAccount(ownerPk, obligationPk, rentLamports));
            list.push(ixSaveInitObligation(ownerPk, obligationPk));
          }
          const borrowIxIndex = list.length;
          list.push(ixFlashBorrow(ownerPk, kLma, flashRes, debtLiqAta, plan.flashBorrowAtoms));
          list.push(...cleanSwapIxs);
          list.push(...refreshReserveIxs);
          list.push(ixSaveDepositAndCollateral(ownerPk, obligationPk, collM.keys, collLiqAta, collCTokenAta, depositAtoms));
          list.push(ixSaveRefreshReserve(collM.keys));
          list.push(ixSaveRefreshReserve(debtM.keys));
          list.push(ixSaveRefreshObligation(obligationPk, [...postDepReserves, ...existingBorReserves]));
          list.push(ixSaveBorrow(ownerPk, obligationPk, debtM.keys, debtLiqAta, postDepReserves, plan.borrowAtoms));
          list.push(ixFlashRepay(ownerPk, kLma, flashRes, debtLiqAta, plan.flashBorrowAtoms, borrowIxIndex));
          if (feeIx) list.push(feeIx);
          return list;
        };

        const tableAddrs = [...new Set([KAMINO_MAIN_LUT, ...pieces.tables])];
        const alts = await lookupTables(tableAddrs);
        const probeWire = new VersionedTransaction(
          new TransactionMessage({ payerKey: ownerPk, recentBlockhash: bh.value.blockhash, instructions: buildIxs(MAX_UNITS, 25_000) }).compileToV0Message(alts),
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
    return { ok: false, code: "sim-failed", message: "Save atomic sim failed: " + (firstErr?.err || "unknown").slice(0, 140) };
  }
  const bestOut = winners.reduce((m, w) => (w.outAtoms > m ? w.outAtoms : m), 0n);
  const near = winners.filter((w) => w.outAtoms * 10_000n >= bestOut * 9_998n);
  near.sort((a, b) => a.cuUsed - b.cuUsed || a.bytes - b.bytes);
  const win = near[0];

  const appliedFeeUsd = platFee ? platFee.usd : usdcFeeAtoms > 0n ? Number(usdcFeeAtoms) / 1e6 : 0;
  const flashFeeUsd = isLong
    ? Number(plan.flashFeeAtoms) / 1e6
    : (Number(plan.flashFeeAtoms) / 10 ** assetM.keys.decimals) * assetM.priceUsd;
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
      side: req.side,
      symbol: assetM.keys.symbol,
      marginUsd: plan.marginUsd,
      leverage: plan.leverage,
      maxSafeLeverage: isLong ? pool.maxLongLeverage : pool.maxShortLeverage,
      notionalUsd: plan.notionalUsd,
      debtUsd: plan.debtUsd,
      expectedLtvPct: plan.expectedLtvPct,
      worstCaseLtvPct: plan.worstCaseLtvPct,
      liquidationPrice: plan.liquidationPrice,
      netCarryApy: plan.netCarryApy,
      priceImpactPct: win.priceImpactPct,
      flashFeeUsd,
      platformFeeUsd: appliedFeeUsd,
      platformFeeBps: feeIx ? VENUE_FEE_BPS : 0,
    },
    summary: `1-TX Atomic ${plan.leverage.toFixed(1)}× ${req.side.toUpperCase()} ${assetM.keys.symbol} ($${plan.notionalUsd.toFixed(0)}) via ${win.routeLabel} · ${Math.round(win.cuUsed / 1000)}k CU · ${win.bytes}B`,
  };
}

/** 1-TX Cross-Protocol Atomic Close for an active Save (Solend) Main Pool leveraged position. */
export async function buildSaveAtomicUnwind(opts: {
  wallet: string;
  collReserveId: string;
  debtReserveId: string;
  slippageBps?: number;
}): Promise<{ ok: true; tx: string; bytes: number; cuUsed: number; cuLimit: number; routeLabel: string; summary: string } | { ok: false; code: string; message: string }> {
  const slippageBps = Math.max(15, Math.min(300, Math.round(opts.slippageBps ?? 75)));
  const ownerPk = new PublicKey(opts.wallet);
  const obligationPk = await deriveSaveObligation(opts.wallet);

  const [saveMap, obInfo, bh, solBalRes, treasuryUsdcAta] = await Promise.all([
    fetchSaveMetrics(),
    rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [obligationPk.toBase58(), { encoding: "base64", commitment: "confirmed" }], 5000),
    rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 5000),
    rpc<{ value: number }>("getBalance", [opts.wallet, { commitment: "confirmed" }], 4000).catch(() => null),
    getTreasuryUsdcAta(),
  ]);

  const collM = saveMap.get(opts.collReserveId);
  const debtM = saveMap.get(opts.debtReserveId);
  const ob = obInfo?.value?.data?.[0] ? decodeSaveObligation(Buffer.from(obInfo.value.data[0], "base64")) : null;
  if (!collM || !debtM || !ob) return { ok: false, code: "no-position", message: "No active Save margin position found." };

  const dep = ob.deposits.find((d) => d.reserve === collM.keys.address);
  const bor = ob.borrows.find((b) => b.reserve === debtM.keys.address);
  if (!dep || !bor || dep.depositedAmount <= 0n || bor.borrowedAmountAtoms <= 0n) {
    return { ok: false, code: "no-position", message: "Matching leveraged balance not found." };
  }

  const flashKaminoId = SAVE_FLASH_RESERVE_BY_MINT[debtM.keys.mint];
  if (!flashKaminoId) return { ok: false, code: "no-flash", message: "Flash liquidity unavailable." };
  const flashRes = (await getDecodedReserves([flashKaminoId])).get(flashKaminoId);
  if (!flashRes) return { ok: false, code: "no-flash", message: "Flash reserve decode failed." };

  const flashBorrowAtoms = bor.borrowedAmountAtoms + (bor.borrowedAmountAtoms * 5n) / 10_000n + 10n;
  const flashFee = scaledFeeAtoms(flashBorrowAtoms, flashRes.flashLoanFeeSf);
  const needDebtOut = flashBorrowAtoms + flashFee;

  // Estimate collateral underlying amount from USD value (Save cToken exchange rate >= 1)
  const collUnderlyingAtoms = BigInt(Math.max(1, Math.floor((dep.marketValueUsd / collM.priceUsd) * 10 ** collM.keys.decimals * 0.995)));
  const q = await quote(collM.keys.mint, debtM.keys.mint, collUnderlyingAtoms.toString(), slippageBps, 20, { noFee: true });
  if (BigInt(q.otherAmountThreshold) < needDebtOut) {
    return { ok: false, code: "underwater", message: "Swap proceeds at max slippage are below debt repayment." };
  }
  const pieces = await jupSwapInstructionsRaw(q, opts.wallet);

  const kLma = deriveLendingMarketAuthority(KAMINO_MAIN_MARKET);
  const collLiqAta = deriveAta(opts.wallet, collM.keys.mint, TOKEN_PROGRAM);
  const debtLiqAta = deriveAta(opts.wallet, debtM.keys.mint, TOKEN_PROGRAM);
  const collCTokenAta = deriveAta(opts.wallet, collM.keys.collateralMintAddress, TOKEN_PROGRAM);

  const allDepIds = ob.deposits.map((d) => d.reserve);
  const allBorIds = ob.borrows.map((b) => b.reserve);
  const afterBorIds = allBorIds.filter((id) => id !== debtM.keys.address);
  const refreshAllIxs = [...new Set([...allDepIds, ...allBorIds])]
    .map((id) => saveMap.get(id)?.keys)
    .filter((k): k is SaveReserveKeys & { symbol: string } => !!k)
    .map(ixSaveRefreshReserve);

  const solPx = saveMap.get(SAVE_TRACKED_RESERVES[1].address)?.priceUsd ?? null;
  const rawCloseFee = dep.marketValueUsd > 0 ? venueFee(dep.marketValueUsd, solPx) : null;
  const closeFee = rawCloseFee && Number(solBalRes?.value ?? 0) >= rawCloseFee.lamports + 5_000_000 ? rawCloseFee : null;
  const closeUsdcFeeUsd = VENUE_FEE_BPS > 0 && dep.marketValueUsd > 0 ? (dep.marketValueUsd * VENUE_FEE_BPS) / 10_000 : 0;
  const closeUsdcAtoms = !closeFee && treasuryUsdcAta && debtM.keys.mint === USDC && closeUsdcFeeUsd >= 0.01
    ? BigInt(Math.min(250_000_000, Math.floor(closeUsdcFeeUsd * 1e6)))
    : 0n;
  const closeFeeIx = closeFee
    ? venueFeeIx(ownerPk, closeFee)
    : closeUsdcAtoms > 0n && treasuryUsdcAta
      ? splUsdcFeeIx(debtLiqAta, treasuryUsdcAta, ownerPk, closeUsdcAtoms)
      : null;

  const u64Max = 0xffffffffffffffffn;
  const buildIxs = (cuLimit: number): TransactionInstruction[] => {
    const out: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 40_000 }),
    ];
    const borrowIxIdx = out.length;
    out.push(ixFlashBorrow(ownerPk, kLma, flashRes, debtLiqAta, flashBorrowAtoms));
    out.push(...refreshAllIxs);
    out.push(ixSaveRefreshObligation(obligationPk, [...allDepIds, ...allBorIds]));
    out.push(ixSaveRepay(ownerPk, obligationPk, debtM.keys, debtLiqAta, u64Max));
    out.push(ixSaveRefreshReserve(collM.keys));
    out.push(ixSaveRefreshObligation(obligationPk, [...allDepIds, ...afterBorIds]));
    out.push(ixSaveWithdrawAndRedeem(ownerPk, obligationPk, collM.keys, collCTokenAta, collLiqAta, u64Max));
    out.push(...pieces.body);
    out.push(ixFlashRepay(ownerPk, kLma, flashRes, debtLiqAta, flashBorrowAtoms, borrowIxIdx));
    if (closeFeeIx) out.push(closeFeeIx);
    return out;
  };

  const alts = await lookupTables([...new Set([KAMINO_MAIN_LUT, ...pieces.tables])]);
  const probeWire = new VersionedTransaction(
    new TransactionMessage({ payerKey: ownerPk, recentBlockhash: bh.value.blockhash, instructions: buildIxs(MAX_UNITS) }).compileToV0Message(alts),
  ).serialize();
  if (probeWire.length > 1232) return { ok: false, code: "tx-too-large", message: "Atomic close exceeded 1232 bytes." };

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

/** Reads deterministic Save Main Pool Obligation via 1ms local RPC and presents leveraged positions as CEX rows. */
export async function readSaveAtomicPositions(wallet: string): Promise<VenuePosition[]> {
  const obPk = await deriveSaveObligation(wallet);
  const [obInfo, saveMap] = await Promise.all([
    rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [obPk.toBase58(), { encoding: "base64", commitment: "confirmed" }], 4000).catch(() => null),
    fetchSaveMetrics().catch(() => new Map<string, SaveReserveMetrics>()),
  ]);
  const raw = obInfo?.value?.data?.[0];
  if (!raw) return [];
  const ob = decodeSaveObligation(Buffer.from(raw, "base64"));
  if (!ob || !(ob.depositedValueUsd >= 10 && ob.borrowedValueUsd >= 5)) return [];

  const usdcDep = ob.deposits.find((d) => d.reserve === SAVE_USDC_RESERVE.address && d.marketValueUsd >= 5);
  const usdcBor = ob.borrows.find((b) => b.reserve === SAVE_USDC_RESERVE.address && b.marketValueUsd >= 5);
  const usdcM = saveMap.get(SAVE_USDC_RESERVE.address);
  const out: VenuePosition[] = [];

  if (usdcBor) {
    for (const d of ob.deposits) {
      if (d.reserve === SAVE_USDC_RESERVE.address || d.marketValueUsd < 5) continue;
      const m = saveMap.get(d.reserve);
      if (!m || !(m.priceUsd > 0)) continue;
      const equity = Math.max(0.01, d.marketValueUsd - usdcBor.marketValueUsd);
      const lev = Math.max(1, d.marketValueUsd / equity);
      if (lev < 1.05) continue;
      const lt = Math.min(0.90, Math.max(0.65, m.liqThresholdPct / 100));
      const liq = m.priceUsd * (usdcBor.marketValueUsd / (d.marketValueUsd * lt));
      const carryYear = m.supplyApy * (d.marketValueUsd / equity) - (usdcM?.borrowApy ?? 0) * (usdcBor.marketValueUsd / equity);
      out.push({
        venue: "jupiter",
        id: `atomic:save:${d.reserve}:${usdcBor.reserve}`,
        market: d.reserve,
        symbol: canon(canonicalAtomicPerpSymbol(m.keys.symbol)),
        side: "long",
        sizeUsd: d.marketValueUsd,
        collateralUsd: equity,
        collateralToken: "USDC",
        entry: null,
        mark: m.priceUsd,
        liq,
        pnlUsd: null,
        leverage: lev,
        carryYear,
        atomic: { protocol: "save", collReserveId: d.reserve, debtReserveId: usdcBor.reserve },
      });
    }
  }

  if (usdcDep) {
    for (const b of ob.borrows) {
      if (b.reserve === SAVE_USDC_RESERVE.address || b.marketValueUsd < 5) continue;
      const m = saveMap.get(b.reserve);
      if (!m || !(m.priceUsd > 0)) continue;
      const equity = Math.max(0.01, usdcDep.marketValueUsd - b.marketValueUsd);
      const lev = Math.max(1, b.marketValueUsd / equity);
      if (lev < 1.05) continue;
      const lt = Math.min(0.90, Math.max(0.70, (usdcM?.liqThresholdPct ?? 75) / 100));
      const liq = m.priceUsd * ((usdcDep.marketValueUsd * lt) / b.marketValueUsd);
      const carryYear = (usdcM?.supplyApy ?? 0) * (usdcDep.marketValueUsd / equity) - m.borrowApy * (b.marketValueUsd / equity);
      out.push({
        venue: "jupiter",
        id: `atomic:save:${usdcDep.reserve}:${b.reserve}`,
        market: b.reserve,
        symbol: canon(canonicalAtomicPerpSymbol(m.keys.symbol)),
        side: "short",
        sizeUsd: b.marketValueUsd,
        collateralUsd: equity,
        collateralToken: "USDC",
        entry: null,
        mark: m.priceUsd,
        liq,
        pnlUsd: null,
        leverage: lev,
        carryYear,
        atomic: { protocol: "save", collReserveId: usdcDep.reserve, debtReserveId: b.reserve },
      });
    }
  }
  return out;
}
