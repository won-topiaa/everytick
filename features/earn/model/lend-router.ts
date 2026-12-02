import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM, maxSafeLeverageFor } from "./flashmultiply.ts";

export type LendingPoolVenue = "kamino" | "juplend" | "save" | "p0";

export const P0_MARGINFI_PROGRAM = "MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA";
export const JUP_LEND_VAULTS_PROGRAM = "jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi";
export const SAVE_LENDING_PROGRAM = "So1endDq2YkqhipRh3WViPa8hdiSpxWy6z3Z6tMCpAo";
export const SAVE_MAIN_MARKET = "4UpD2fh7xH3VP9QQaXtsS1YY3bxzWhtfpks7FatyKvdY";
export const SAVE_MAIN_AUTHORITY = "DdZR6zRFiUt4S5mg7AV1uKB2z1f1WzcNYCaTEEWPAuby";
export const SAVE_MAIN_OBLIGATION_SEED = "4UpD2fh7xH3VP9QQaXtsS1YY3bxzWhtf";
export const SAVE_OBLIGATION_SPACE = 1300;
export const SYSVAR_CLOCK = "SysvarC1ock11111111111111111111111111111111";
export const SYSVAR_RENT = "SysvarRent111111111111111111111111111111111";

export interface LendPoolCandidate {
  venue: LendingPoolVenue;
  poolId: string;
  vaultId?: number;
  debtMint?: string;
  debtDecimals?: number;
  debtPriceUsd?: number;
  reserveId: string;
  usdcReserveId: string;
  market: string;
  marketName: string;
  lut?: string;
  symbol: string;
  perpSymbol: string;
  mint: string;
  decimals: number;
  priceUsd: number;
  maxLtvPct: number;
  liqThresholdPct: number;
  borrowFactorPct: number;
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
  availUsdcUsd: number;
  flashFeeBps: number;
}

export interface UnifiedAtomicMarket {
  symbol: string;
  perpSymbol: string;
  market: string;
  marketName: string;
  reserveId: string;
  mint: string;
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
  poolCount: number;
  bestLongPool: LendingPoolVenue | null;
  bestShortPool: LendingPoolVenue | null;
  pools: LendPoolCandidate[];
}

/** Exact annualized net carry APY (fraction) for a candidate lending pool at target leverage. */
export function netCarryApyFor(pool: LendPoolCandidate, side: "long" | "short", leverage: number): number {
  if (side === "long") {
    return pool.supplyApy * leverage - pool.usdcBorrowApy * Math.max(0, leverage - 1);
  }
  return pool.usdcSupplyApy * (leverage + 1) - pool.borrowApy * leverage;
}

/**
 * Multi-Lending-Pool Router: filters eligible non-Drift pools (Kamino / Jupiter Lend / Save)
 * and ranks them strictly by highest Net Carry APY, breaking near-ties (<= 25 bps/yr) by
 * safety headroom (maxSafeLev - leverage) and deeper borrowable liquidity.
 */
export function rankLendPools(
  pools: readonly LendPoolCandidate[],
  side: "long" | "short",
  leverage: number,
  marginUsd: number,
): LendPoolCandidate[] {
  const notionalUsd = marginUsd * leverage;
  const needDebtUsd = side === "long" ? marginUsd * Math.max(0, leverage - 1) : notionalUsd;

  const eligible = pools.filter((p) => {
    if (side === "long") {
      return p.canLong && p.maxLongLeverage >= leverage && p.availUsdcUsd >= needDebtUsd * 1.05;
    }
    return p.canShort && p.maxShortLeverage >= leverage && p.availBorrowUsd >= needDebtUsd * 1.05;
  });

  return [...eligible].sort((a, b) => {
    const carryA = netCarryApyFor(a, side, leverage);
    const carryB = netCarryApyFor(b, side, leverage);
    if (Math.abs(carryA - carryB) > 0.0025) return carryB - carryA;
    const maxA = side === "long" ? a.maxLongLeverage : a.maxShortLeverage;
    const maxB = side === "long" ? b.maxLongLeverage : b.maxShortLeverage;
    const headDiff = (maxB - leverage) - (maxA - leverage);
    if (Math.abs(headDiff) > 0.15) return headDiff;
    const liqA = side === "long" ? a.availUsdcUsd : a.availBorrowUsd;
    const liqB = side === "long" ? b.availUsdcUsd : b.availBorrowUsd;
    return liqB - liqA;
  });
}

/**
 * Merges multi-protocol lending pools per mint into one seamless CEX market list.
 * Exposes the highest safe Long/Short leverage and best carry across all venues.
 */
export function mergeMultiPoolMarkets(allPools: readonly LendPoolCandidate[], feeBps = 2): UnifiedAtomicMarket[] {
  const byMint = new Map<string, LendPoolCandidate[]>();
  for (const p of allPools) {
    if (!p.mint || (!p.canLong && !p.canShort)) continue;
    const list = byMint.get(p.mint) || [];
    list.push(p);
    byMint.set(p.mint, list);
  }

  const out: UnifiedAtomicMarket[] = [];
  for (const [, list] of byMint) {
    const longEligible = list.filter((p) => p.canLong && p.maxLongLeverage >= 1.2);
    const shortEligible = list.filter((p) => p.canShort && p.maxShortLeverage >= 1.2);
    if (!longEligible.length && !shortEligible.length) continue;

    // Best default pool for Long (prefer highest maxLongLev, then best net carry at 2x)
    const bestLong = [...longEligible].sort(
      (a, b) => b.maxLongLeverage - a.maxLongLeverage || netCarryApyFor(b, "long", 2) - netCarryApyFor(a, "long", 2),
    )[0] ?? null;

    // Best default pool for Short (prefer highest maxShortLev, then lowest borrowApy / best carry at 1.4x)
    const bestShort = [...shortEligible].sort(
      (a, b) =>
        (b.maxShortLeverage - a.maxShortLeverage > 0.15 ? 1 : a.maxShortLeverage - b.maxShortLeverage > 0.15 ? -1 : 0)
        || netCarryApyFor(b, "short", 1.4) - netCarryApyFor(a, "short", 1.4),
    )[0] ?? null;

    const primary = bestLong ?? bestShort ?? list[0];
    const suppliedUsd = list.reduce((s, p) => s + p.suppliedUsd, 0);
    const availBorrowUsd = shortEligible.reduce((s, p) => s + p.availBorrowUsd, 0);
    const bestPrice = list.find((p) => p.priceUsd > 0)?.priceUsd ?? primary.priceUsd;

    out.push({
      symbol: primary.symbol,
      perpSymbol: primary.perpSymbol,
      market: primary.market,
      marketName: list.length > 1 ? `${list.length} Pools` : primary.marketName,
      reserveId: primary.reserveId,
      mint: primary.mint,
      priceUsd: bestPrice,
      maxLtvPct: Math.max(...list.map((p) => p.maxLtvPct)),
      liqThresholdPct: Math.max(...list.map((p) => p.liqThresholdPct)),
      maxLongLeverage: longEligible.length ? Math.max(...longEligible.map((p) => p.maxLongLeverage)) : 0,
      maxShortLeverage: shortEligible.length ? Math.max(...shortEligible.map((p) => p.maxShortLeverage)) : 0,
      canLong: !!bestLong,
      canShort: !!bestShort,
      supplyApy: bestLong?.supplyApy ?? primary.supplyApy,
      borrowApy: bestShort?.borrowApy ?? primary.borrowApy,
      usdcSupplyApy: bestShort?.usdcSupplyApy ?? primary.usdcSupplyApy,
      usdcBorrowApy: bestLong?.usdcBorrowApy ?? primary.usdcBorrowApy,
      suppliedUsd,
      availBorrowUsd,
      flashFeeBps: Math.min(...list.map((p) => p.flashFeeBps)),
      feeBps,
      poolCount: list.length,
      bestLongPool: bestLong?.venue ?? null,
      bestShortPool: bestShort?.venue ?? null,
      pools: list,
    });
  }

  return out.sort((a, b) => b.suppliedUsd - a.suppliedUsd);
}

/** Max safe leverage helper for Jupiter Lend Fluid vaults (zero borrowFactor drag, cf in 0..100). */
export function jupLendMaxLongLeverage(collateralFactorPct: number): number {
  if (!(collateralFactorPct >= 30)) return 0;
  // Unlocks real on-chain Jupiter Lend vault leverage: 94% CF correlated LST/SOL vaults -> 13.4x, 92% -> 10.6x, 90% -> 8.8x
  const factor = collateralFactorPct >= 88 ? 0.985 : 0.97;
  const safeLtv = Math.min(0.938, (collateralFactorPct / 100) * factor);
  if (safeLtv >= 0.938) return 16.0;
  return Math.min(16.0, Math.max(1.2, Math.floor((1 / (1 - safeLtv)) * 10) / 10));
}

/** Max safe leverage helper for Save (Solend) reserves (uses loanToValuePct and borrowWeightPct). */
export function saveMaxLeverage(ltvPct: number, side: "long" | "short", borrowWeightPct = 100): number {
  return maxSafeLeverageFor(ltvPct, side, borrowWeightPct);
}

/**
 * Max safe leverage helper for 0.xyz (Project 0 / Marginfi v2) unified cross-margin banks.
 *  - Long (asset collateral, USDC debt): effective LTV = assetWeightInit / usdcLiabilityWeightInit.
 *  - Short (USDC collateral, asset debt): (L + 1) * usdcAssetWeightInit * 0.88 >= L * assetLiabilityWeightInit.
 */
export function p0MaxLeverage(
  assetWeightInit: number,
  liabilityWeightInit: number,
  side: "long" | "short",
  usdcAssetWeightInit = 1.0,
  usdcLiabilityWeightInit = 1.1,
): number {
  if (side === "long") {
    if (!(assetWeightInit >= 0.35) || !(usdcLiabilityWeightInit > 0)) return 0;
    const rawLtv = Math.min(0.95, assetWeightInit / usdcLiabilityWeightInit);
    const safeLtv = Math.min(0.92, rawLtv * 0.97);
    if (safeLtv < 0.25) return 0;
    const lev = Math.floor((1 / (1 - safeLtv)) * 10) / 10;
    return lev >= 1.2 ? Math.min(12.0, lev) : 0;
  }
  if (!(liabilityWeightInit >= 1.0) || !(usdcAssetWeightInit >= 0.8)) return 0;
  const effColl = usdcAssetWeightInit * 0.94;
  const denom = liabilityWeightInit - effColl;
  if (denom <= 0.05) return 8.0;
  const lev = Math.floor((effColl / denom) * 10) / 10;
  return lev >= 1.2 ? Math.min(8.0, lev) : 0;
}

// ---- Zero-SDK Save (Solend) Main Pool Obligation Decoder & Instruction Builders ----
// All opcodes and 1,300-byte Obligation offsets verified bit-for-bit against live mainnet Save transactions.

export interface DecodedSaveObligation {
  version: number;
  lastUpdateSlot: bigint;
  lendingMarket: string;
  owner: string;
  depositedValueUsd: number;
  borrowedValueUsd: number;
  deposits: { reserve: string; depositedAmount: bigint; marketValueUsd: number }[];
  borrows: { reserve: string; borrowedAmountAtoms: bigint; marketValueUsd: number }[];
}

function readU64LE(buf: Uint8Array, off: number): bigint {
  let out = 0n;
  for (let i = 7; i >= 0; i--) out = (out << 8n) | BigInt(buf[off + i]);
  return out;
}

function readU128LE(buf: Uint8Array, off: number): bigint {
  let out = 0n;
  for (let i = 15; i >= 0; i--) out = (out << 8n) | BigInt(buf[off + i]);
  return out;
}

function wadToNumber(w: bigint): number {
  const whole = w / 1_000_000_000_000_000_000n;
  const frac = w % 1_000_000_000_000_000_000n;
  return Number(whole) + Number(frac) / 1e18;
}

export function decodeSaveObligation(data: Uint8Array): DecodedSaveObligation | null {
  if (data.length < 204 || data[0] !== 1) return null;
  const version = data[0];
  const lastUpdateSlot = readU64LE(data, 1);
  const lendingMarket = new PublicKey(data.subarray(10, 42)).toBase58();
  const owner = new PublicKey(data.subarray(42, 74)).toBase58();
  const depositedValueUsd = wadToNumber(readU128LE(data, 74));
  const borrowedValueUsd = wadToNumber(readU128LE(data, 90));
  const depLen = data[202];
  const borLen = data[203];

  const deposits: DecodedSaveObligation["deposits"] = [];
  const borrows: DecodedSaveObligation["borrows"] = [];
  let off = 204;
  for (let i = 0; i < depLen && off + 88 <= data.length; i++) {
    const reserve = new PublicKey(data.subarray(off, off + 32)).toBase58();
    const depositedAmount = readU64LE(data, off + 32);
    const marketValueUsd = wadToNumber(readU128LE(data, off + 40));
    deposits.push({ reserve, depositedAmount, marketValueUsd });
    off += 88;
  }
  for (let i = 0; i < borLen && off + 112 <= data.length; i++) {
    const reserve = new PublicKey(data.subarray(off, off + 32)).toBase58();
    const borrowedWads = readU128LE(data, off + 48);
    // Ceil divide WAD (10^18) to exact token atoms
    const borrowedAmountAtoms = (borrowedWads + 999_999_999_999_999_999n) / 1_000_000_000_000_000_000n;
    const marketValueUsd = wadToNumber(readU128LE(data, off + 64));
    borrows.push({ reserve, borrowedAmountAtoms, marketValueUsd });
    off += 112;
  }
  return { version, lastUpdateSlot, lendingMarket, owner, depositedValueUsd, borrowedValueUsd, deposits, borrows };
}

export async function deriveSaveObligation(owner: string): Promise<PublicKey> {
  return PublicKey.createWithSeed(
    new PublicKey(owner),
    SAVE_MAIN_OBLIGATION_SEED,
    new PublicKey(SAVE_LENDING_PROGRAM),
  );
}

const SOLEND_PK = new PublicKey(SAVE_LENDING_PROGRAM);
const TOKEN_PK = new PublicKey(TOKEN_PROGRAM);
const SAVE_MKT_PK = new PublicKey(SAVE_MAIN_MARKET);
const SAVE_AUTH_PK = new PublicKey(SAVE_MAIN_AUTHORITY);

function opU64(op: number, amount: bigint): Buffer {
  const b = Buffer.alloc(9);
  b[0] = op;
  b.writeBigUInt64LE(amount, 1);
  return b;
}

export interface SaveReserveKeys {
  address: string;
  mint: string;
  decimals: number;
  collateralMintAddress: string;
  collateralSupplyAddress: string;
  liquidityAddress: string;
  liquidityFeeReceiverAddress: string;
  pythOracle: string;
  switchboardOracle: string;
}

/** Save opcode 3: RefreshReserve */
export function ixSaveRefreshReserve(r: SaveReserveKeys): TransactionInstruction {
  return new TransactionInstruction({
    programId: SOLEND_PK,
    keys: [
      { pubkey: new PublicKey(r.address), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(r.pythOracle), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(r.switchboardOracle), isSigner: false, isWritable: false },
    ],
    data: Buffer.from([3]),
  });
}

/** Save deterministic Obligation account creation via createAccountWithSeed */
export function ixSaveCreateObligationAccount(owner: PublicKey, obligation: PublicKey, lamports: number): TransactionInstruction {
  return SystemProgram.createAccountWithSeed({
    fromPubkey: owner,
    newAccountPubkey: obligation,
    basePubkey: owner,
    seed: SAVE_MAIN_OBLIGATION_SEED,
    lamports,
    space: SAVE_OBLIGATION_SPACE,
    programId: SOLEND_PK,
  });
}

/** Save opcode 6: InitObligation */
export function ixSaveInitObligation(owner: PublicKey, obligation: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: SOLEND_PK,
    keys: [
      { pubkey: obligation, isSigner: false, isWritable: true },
      { pubkey: SAVE_MKT_PK, isSigner: false, isWritable: false },
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: new PublicKey(SYSVAR_CLOCK), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(SYSVAR_RENT), isSigner: false, isWritable: false },
      { pubkey: TOKEN_PK, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([6]),
  });
}

/** Save opcode 7: RefreshObligation */
export function ixSaveRefreshObligation(obligation: PublicKey, reserveAddresses: string[]): TransactionInstruction {
  return new TransactionInstruction({
    programId: SOLEND_PK,
    keys: [
      { pubkey: obligation, isSigner: false, isWritable: true },
      ...reserveAddresses.map((addr) => ({ pubkey: new PublicKey(addr), isSigner: false, isWritable: false })),
    ],
    data: Buffer.from([7]),
  });
}

/** Save opcode 14: DepositReserveLiquidityAndObligationCollateral (verified 14-account mainnet layout) */
export function ixSaveDepositAndCollateral(
  owner: PublicKey,
  obligation: PublicKey,
  r: SaveReserveKeys,
  userSourceLiquidityAta: PublicKey,
  userCollateralAta: PublicKey,
  liquidityAmount: bigint,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: SOLEND_PK,
    keys: [
      { pubkey: userSourceLiquidityAta, isSigner: false, isWritable: true },
      { pubkey: userCollateralAta, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(r.address), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(r.liquidityAddress), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(r.collateralMintAddress), isSigner: false, isWritable: true },
      { pubkey: SAVE_MKT_PK, isSigner: false, isWritable: false },
      { pubkey: SAVE_AUTH_PK, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(r.collateralSupplyAddress), isSigner: false, isWritable: true },
      { pubkey: obligation, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: new PublicKey(r.pythOracle), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(r.switchboardOracle), isSigner: false, isWritable: false },
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: TOKEN_PK, isSigner: false, isWritable: false },
    ],
    data: opU64(14, liquidityAmount),
  });
}

/** Save opcode 10: BorrowObligationLiquidity (verified mainnet layout with trailing deposit reserves) */
export function ixSaveBorrow(
  owner: PublicKey,
  obligation: PublicKey,
  borrowRes: SaveReserveKeys,
  userDestLiquidityAta: PublicKey,
  depositReserveAddresses: string[],
  liquidityAmount: bigint,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: SOLEND_PK,
    keys: [
      { pubkey: new PublicKey(borrowRes.liquidityAddress), isSigner: false, isWritable: true },
      { pubkey: userDestLiquidityAta, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(borrowRes.address), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(borrowRes.liquidityFeeReceiverAddress), isSigner: false, isWritable: true },
      { pubkey: obligation, isSigner: false, isWritable: true },
      { pubkey: SAVE_MKT_PK, isSigner: false, isWritable: false },
      { pubkey: SAVE_AUTH_PK, isSigner: false, isWritable: false },
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: TOKEN_PK, isSigner: false, isWritable: false },
      ...depositReserveAddresses.map((addr) => ({ pubkey: new PublicKey(addr), isSigner: false, isWritable: true })),
    ],
    data: opU64(10, liquidityAmount),
  });
}

/** Save opcode 11: RepayObligationLiquidity */
export function ixSaveRepay(
  owner: PublicKey,
  obligation: PublicKey,
  repayRes: SaveReserveKeys,
  userSourceLiquidityAta: PublicKey,
  liquidityAmount: bigint,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: SOLEND_PK,
    keys: [
      { pubkey: userSourceLiquidityAta, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(repayRes.liquidityAddress), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(repayRes.address), isSigner: false, isWritable: true },
      { pubkey: obligation, isSigner: false, isWritable: true },
      { pubkey: SAVE_MKT_PK, isSigner: false, isWritable: false },
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: TOKEN_PK, isSigner: false, isWritable: false },
    ],
    data: opU64(11, liquidityAmount),
  });
}

/** Save opcode 15: WithdrawObligationCollateralAndRedeemReserveCollateral (verified mainnet layout) */
export function ixSaveWithdrawAndRedeem(
  owner: PublicKey,
  obligation: PublicKey,
  withdrawRes: SaveReserveKeys,
  userDestCollateralAta: PublicKey,
  userDestLiquidityAta: PublicKey,
  collateralAmount: bigint,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: SOLEND_PK,
    keys: [
      { pubkey: new PublicKey(withdrawRes.collateralSupplyAddress), isSigner: false, isWritable: true },
      { pubkey: userDestCollateralAta, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(withdrawRes.address), isSigner: false, isWritable: true },
      { pubkey: obligation, isSigner: false, isWritable: true },
      { pubkey: SAVE_MKT_PK, isSigner: false, isWritable: false },
      { pubkey: SAVE_AUTH_PK, isSigner: false, isWritable: false },
      { pubkey: userDestLiquidityAta, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(withdrawRes.collateralMintAddress), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(withdrawRes.liquidityAddress), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: TOKEN_PK, isSigner: false, isWritable: false },
    ],
    data: opU64(15, collateralAmount),
  });
}
