import "server-only";
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  AssetTag,
  Project0Client,
  computeBankAvailableLiquidity,
  computeBankTotalDeposits,
  computeInterestRates,
  getConfig,
  getPriceWithConfidence,
  makeBeginFlashLoanIx,
  makeEndFlashLoanIx,
  type Bank,
} from "@0dotxyz/p0-ts-sdk";
import { USDC } from "@/features/wallet/model/pnl";
import { rpc, rpcUrls } from "@/lib/server/rpc";
import { lookupTables, quote } from "@/features/spot/server/swap";
import { tokenKnown } from "@/features/spot/server/tokens";
import { TOKEN_PROGRAM, canonicalAtomicPerpSymbol, computeMultiplyPlan, deriveAta } from "../model/flashmultiply";
import { p0MaxLeverage, type LendPoolCandidate } from "../model/lend-router";
import { getTreasuryUsdcAta, jupSwapInstructionsRaw, splUsdcFeeIx, type AtomicMultiplyBuildRequest, type AtomicMultiplyBuildResult } from "./flashmultiply";
import { VENUE_FEE_BPS } from "@/features/perps/server/venuetrade/fee";
import { canon } from "@/features/perps/model/venues";
import type { VenuePosition } from "@/features/perps/model/venuetrade";

const P0_USDC_BANK = "2s37akK2eyBbp8DZgCm7RtsaEz8eJP3Nxd4urLHQv7yB";
const P0_CACHE_TTL_MS = 45_000;

/** Verified mainnet mint -> canonical symbol map for 0.xyz (Marginfi v2) banks. */
const P0_KNOWN_MINTS: Readonly<Record<string, string>> = {
  So11111111111111111111111111111111111111112: "SOL",
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: "JITOSOL",
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: "BSOL",
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: "MSOL",
  LSTxxxnJzKDFSLr4dUkPcmCf5VyryEqzPLz5j4bpxFp: "INF",
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: "JUPSOL",
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: "JUP",
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": "WBTC",
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: "cbBTC",
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": "ETH",
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: "WIF",
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: "BONK",
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: "PYTH",
  hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux: "HNT",
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4": "JLP",
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": "RAY",
  rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof: "RENDER",
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: "JTO",
  KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS: "KMNO",
  "2zMMhcVQEXDtdEjfvsFS7S7D5oUodfJHE8vd1gnBouau": "PENGU",
  "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump": "FARTCOIN",
  Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh: "NVDAx",
  XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W: "SPYx",
  Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ: "QQQx",
  XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB: "TSLAx",
  XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp: "AAPLx",
  XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN: "GOOGLx",
  XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ: "MSTRx",
  XsvNBAYkrDRNhA7wPHQfX3ZUXZyZLdnCQRhHW5fCqD2: "HOODx",
  XsueG8BtpquVJX9LVLLEGuViXU3E6HqM1N4kG2vH6rB: "CRCLx",
};

interface P0Cache {
  at: number;
  client: Project0Client | null;
  inflight: Promise<Project0Client> | null;
}

const g = globalThis as unknown as { __etP0Cache?: P0Cache };
const cache: P0Cache = (g.__etP0Cache ??= { at: 0, client: null, inflight: null });

function indexedRpcUrl(): string {
  const urls = rpcUrls().filter((u) => !/127\.0\.0\.1|localhost/.test(u));
  return urls[0] || "https://api.mainnet-beta.solana.com";
}

export async function getP0Client(force = false): Promise<Project0Client> {
  if (!force && cache.client && Date.now() - cache.at < P0_CACHE_TTL_MS) {
    return cache.client;
  }
  if (cache.inflight) return cache.inflight;
  cache.inflight = (async () => {
    const conn = new Connection(indexedRpcUrl(), "confirmed");
    const cfg = getConfig("production");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = await Project0Client.initialize(conn as any, cfg);
    cache.client = client;
    cache.at = Date.now();
    return client;
  })().finally(() => {
    cache.inflight = null;
  });
  return cache.inflight;
}

function resolveP0Symbol(bank: Bank): string | null {
  const mint = bank.mint.toBase58();
  if (P0_KNOWN_MINTS[mint]) return P0_KNOWN_MINTS[mint];
  const sym = (bank as unknown as { tokenSymbol?: string }).tokenSymbol;
  if (sym && /^[A-Za-z0-9._-]{1,16}$/.test(sym)) return sym;
  const known = tokenKnown(mint);
  return known?.symbol || null;
}

function bankPriceUsd(client: Project0Client, bank: Bank): number {
  const px = client.oraclePriceByBank.get(bank.address.toBase58());
  if (!px) return 0;
  const v = Number(getPriceWithConfidence(px, false).price);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function isStandardP0Bank(bank: Bank): boolean {
  const tag = bank.config.assetTag;
  if (tag !== AssetTag.DEFAULT && tag !== AssetTag.SOL) return false;
  const riskTier = String(bank.config.riskTier || "").toLowerCase();
  if (riskTier.includes("isolated")) return false;
  return true;
}

/**
 * Lists live 0.xyz (Project 0 / Marginfi v2) unified cross-margin pools matching our Prime universe.
 * Runs in parallel with Kamino, Jupiter Lend, and Save inside `multipool.ts`.
 */
export async function listP0AtomicPools(supportedSymbols?: Set<string>): Promise<LendPoolCandidate[]> {
  const client = await getP0Client();
  const usdcBank =
    client.getBank(new PublicKey(P0_USDC_BANK))
    || client.getBanksByMint(new PublicKey(USDC), AssetTag.DEFAULT)[0];
  if (!usdcBank) return [];

  const usdcPrice = bankPriceUsd(client, usdcBank) || 1;
  const usdcAvailUsd = Number(computeBankAvailableLiquidity(usdcBank)) * usdcPrice;
  const usdcRates = computeInterestRates(usdcBank);
  const usdcSupplyApy = Number(usdcRates.lendingRate);
  const usdcBorrowApy = Number(usdcRates.borrowingRate);
  const usdcAw = Number(usdcBank.config.assetWeightInit);
  const usdcLw = Number(usdcBank.config.liabilityWeightInit);
  if (!(usdcAvailUsd >= 25_000)) return [];

  const out: LendPoolCandidate[] = [];
  for (const bank of client.banks) {
    if (!isStandardP0Bank(bank)) continue;
    const mint = bank.mint.toBase58();
    if (mint === USDC) continue;
    const symbol = resolveP0Symbol(bank);
    if (!symbol) continue;
    const perpSymbol = canonicalAtomicPerpSymbol(symbol);
    if (
      supportedSymbols
      && supportedSymbols.size > 0
      && !supportedSymbols.has(symbol.toUpperCase())
      && !supportedSymbols.has(perpSymbol)
      && !P0_KNOWN_MINTS[mint]
    ) {
      continue;
    }
    const priceUsd = bankPriceUsd(client, bank);
    if (!(priceUsd > 0)) continue;

    const depUsd = Number(computeBankTotalDeposits(bank)) * priceUsd;
    const availBorrowUsd = Number(computeBankAvailableLiquidity(bank)) * priceUsd;
    if (depUsd < 50_000 && availBorrowUsd < 25_000) continue;

    const aw = Number(bank.config.assetWeightInit);
    const awMaint = Number(bank.config.assetWeightMaint);
    const lw = Number(bank.config.liabilityWeightInit);
    const rates = computeInterestRates(bank);
    const supplyApy = Number(rates.lendingRate);
    const borrowApy = Number(rates.borrowingRate);

    const maxLongLeverage = p0MaxLeverage(aw, lw, "long", usdcAw, usdcLw);
    const maxShortLeverage = p0MaxLeverage(aw, lw, "short", usdcAw, usdcLw);
    const canLong = maxLongLeverage >= 1.2 && usdcAvailUsd >= 25_000;
    const canShort = maxShortLeverage >= 1.2 && availBorrowUsd >= 25_000;
    if (!canLong && !canShort) continue;

    out.push({
      venue: "p0",
      poolId: `p0:${bank.address.toBase58()}`,
      reserveId: bank.address.toBase58(),
      usdcReserveId: usdcBank.address.toBase58(),
      market: client.group.address.toBase58(),
      marketName: "0.xyz Cross-Margin",
      symbol,
      perpSymbol,
      mint,
      decimals: bank.mintDecimals,
      priceUsd,
      maxLtvPct: Math.round((aw / Math.max(1, usdcLw)) * 100),
      liqThresholdPct: Math.round(awMaint * 100),
      borrowFactorPct: Math.round(lw * 100),
      maxLongLeverage,
      maxShortLeverage,
      canLong,
      canShort,
      supplyApy,
      borrowApy,
      usdcSupplyApy,
      usdcBorrowApy,
      suppliedUsd: depUsd,
      availBorrowUsd,
      availUsdcUsd: usdcAvailUsd,
      flashFeeBps: 0,
    });
  }

  return out;
}

/**
 * Builds a single-TX 0.xyz (Project 0) atomic flash-loan leveraged Long or Short using DFlow/Jupiter swap
 * instructions, reusing the user's unified cross-margin account (or creating it in the same transaction)
 * and simulating on our 1ms local Agave RPC before returning to the wallet.
 */
export async function buildP0AtomicPosition(
  req: AtomicMultiplyBuildRequest,
  pool: LendPoolCandidate,
): Promise<AtomicMultiplyBuildResult | { ok: false; code: string; message: string }> {
  try {
    const client = await getP0Client();
    const owner = new PublicKey(req.wallet);
    const assetBank = client.getBank(new PublicKey(pool.reserveId));
    const usdcBank = client.getBank(new PublicKey(pool.usdcReserveId));
    if (!assetBank || !usdcBank) {
      return { ok: false, code: "no-bank", message: "0.xyz bank unavailable." };
    }

    const slippageBps = Math.max(20, Math.min(300, Number(req.slippageBps || 80)));
    const plan = computeMultiplyPlan({
      side: req.side,
      marginUsd: req.marginUsd,
      leverage: req.leverage,
      slippageBps,
      assetPrice: pool.priceUsd,
      assetDecimals: pool.decimals,
      collMaxLtvPct: req.side === "long" ? pool.maxLtvPct : 90,
      collLiqThresholdPct: req.side === "long" ? pool.liqThresholdPct : 95,
      debtBorrowFactorPct: req.side === "long" ? 110 : pool.borrowFactorPct,
      collSupplyApy: req.side === "long" ? pool.supplyApy : pool.usdcSupplyApy,
      debtBorrowApy: req.side === "long" ? pool.usdcBorrowApy : pool.borrowApy,
      flashLoanFeeSf: 0n,
      originationFeeSf: 0n,
    });
    if (!plan.ok) {
      return { ok: false, code: "unsafe-plan", message: plan.message };
    }
    const existing = await client.getAccountAddresses(owner).catch(() => [] as PublicKey[]);
    let wrappedAccount;
    const preIxs: TransactionInstruction[] = [];
    if (existing.length > 0) {
      wrappedAccount = await client.fetchAccount(existing[0], true);
    } else {
      const created = await client.createMarginfiAccountWithProjection(owner);
      wrappedAccount = created.wrappedAccount;
      preIxs.push(created.ix);
    }

    // 1) Swap quote (automatically routes through DFlow JIT Router when DFLOW_API_KEY is set)
    const swapInMint = req.side === "long" ? USDC : pool.mint;
    const swapOutMint = req.side === "long" ? pool.mint : USDC;
    const swapInAtoms = req.side === "long"
      ? Math.max(10_000, Math.floor(plan.notionalUsd * 1e6)).toString()
      : Math.max(1, Math.floor((plan.notionalUsd / pool.priceUsd) * 10 ** pool.decimals)).toString();

    const q = await quote(swapInMint, swapOutMint, swapInAtoms, slippageBps, 24, { noFee: true });
    const swap = await jupSwapInstructionsRaw(q, req.wallet);

    // 2) Build 0.xyz flash-loan inner sequence:
    //    Long:  borrow USDC (flash) -> swap total USDC into Asset -> deposit Asset -> endFlashLoan
    //    Short: borrow Asset (flash) -> swap Asset into USDC -> deposit total USDC -> endFlashLoan
    const innerIxs: TransactionInstruction[] = [];
    let projectedBanks: Bank[];

    if (req.side === "long") {
      const borrowUsdcUi = Math.max(0.01, plan.debtUsd);
      const minAssetOutUi = (Number(q.otherAmountThreshold) / 10 ** pool.decimals) * 0.998;
      const bor = await wrappedAccount.makeBorrowIx(usdcBank.address, borrowUsdcUi);
      const dep = await wrappedAccount.makeDepositIx(assetBank.address, minAssetOutUi);
      innerIxs.push(...bor.instructions, ...swap.body, ...dep.instructions);
      projectedBanks = [assetBank, usdcBank];
    } else {
      const borrowAssetUi = Number(swapInAtoms) / 10 ** pool.decimals;
      const totalUsdcDepositUi = req.marginUsd + (Number(q.otherAmountThreshold) / 1e6) * 0.998;
      const bor = await wrappedAccount.makeBorrowIx(assetBank.address, borrowAssetUi);
      const dep = await wrappedAccount.makeDepositIx(usdcBank.address, totalUsdcDepositUi);
      innerIxs.push(...bor.instructions, ...swap.body, ...dep.instructions);
      projectedBanks = [usdcBank, assetBank];
    }

    // Optional protocol fee in USDC (only if treasury USDC ATA exists)
    const feeAtoms = BigInt(Math.floor((plan.notionalUsd * VENUE_FEE_BPS) / 10_000 * 1e6));
    const treasuryAta = feeAtoms >= 10_000n ? await getTreasuryUsdcAta() : null;
    if (treasuryAta && feeAtoms >= 10_000n) {
      const userUsdcAta = deriveAta(req.wallet, USDC, TOKEN_PROGRAM);
      innerIxs.push(splUsdcFeeIx(userUsdcAta, treasuryAta, owner, feeAtoms));
    }

    // Assemble full tx: [ComputeBudget (2), ...preIxs, beginFlashLoan, ...innerIxs, endFlashLoan]
    const budgetIxs = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1_150_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 150_000 }),
    ];
    const beginIdx = budgetIxs.length + preIxs.length;
    const endIdx = beginIdx + 1 + innerIxs.length;

    const [beginFl, endFl, swapAlts, bh] = await Promise.all([
      makeBeginFlashLoanIx(client.program, wrappedAccount.address, endIdx, owner),
      makeEndFlashLoanIx(client.program, wrappedAccount.address, client.group.address, projectedBanks, owner),
      lookupTables(swap.tables),
      rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 4000),
    ]);

    const allIxs = [...budgetIxs, ...preIxs, ...beginFl.instructions, ...innerIxs, ...endFl.instructions];
    const alts = [...client.addressLookupTables, ...swapAlts];
    const msg = new TransactionMessage({
      payerKey: owner,
      recentBlockhash: bh.value.blockhash,
      instructions: allIxs,
    }).compileToV0Message(alts);
    const tx = new VersionedTransaction(msg);
    const rawBytes = tx.serialize();
    if (rawBytes.length > 1232) {
      return { ok: false, code: "tx-too-large", message: "0.xyz route exceeded 1232 bytes." };
    }

    const b64 = Buffer.from(rawBytes).toString("base64");
    const sim = await rpc<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
      "simulateTransaction",
      [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }],
      8000,
    );
    if (sim?.value?.err !== null) {
      const log = [...(sim?.value?.logs || []), JSON.stringify(sim?.value?.err)].join(" ");
      if (/insufficient funds|InsufficientFunds/i.test(log)) {
        return { ok: false, code: "low-usdc", message: "Insufficient USDC balance for this position." };
      }
      return { ok: false, code: "sim-failed", message: "0.xyz simulation failed: " + log.slice(0, 140) };
    }

    return {
      ok: true,
      tx: b64,
      bytes: rawBytes.length,
      cuUsed: sim.value.unitsConsumed || 420_000,
      cuLimit: 1_150_000,
      feeBps: VENUE_FEE_BPS,
      sponsored: false,
      plan,
      routeLabel: `0.xyz Cross-Margin · ${q.router === "dflow" ? "DFlow JIT" : "Solana DEX"}`,
      summary: `${req.side === "long" ? "Long" : "Short"} ${pool.perpSymbol} ${req.leverage.toFixed(1)}× via 0.xyz`,
    } as unknown as AtomicMultiplyBuildResult;
  } catch (e) {
    return { ok: false, code: "p0-error", message: String((e as Error).message || "0.xyz build failed") };
  }
}

/** Single-TX 0.xyz flash-loan unwind (withdraw collateral -> DFlow swap -> repayAll debt). */
export async function buildP0AtomicUnwind(opts: {
  wallet: string;
  collReserveId: string;
  debtReserveId: string;
  accountAddress?: string;
  slippageBps?: number;
}): Promise<{ ok: true; tx: string; bytes: number; cuUsed: number; cuLimit: number; routeLabel: string; summary: string } | { ok: false; code: string; message: string }> {
  try {
    const client = await getP0Client();
    const owner = new PublicKey(opts.wallet);
    const collBank = client.getBank(new PublicKey(opts.collReserveId));
    const debtBank = client.getBank(new PublicKey(opts.debtReserveId));
    if (!collBank || !debtBank) {
      return { ok: false, code: "no-bank", message: "0.xyz bank not found." };
    }
    const acctPk = opts.accountAddress
      ? new PublicKey(opts.accountAddress)
      : (await client.getAccountAddresses(owner))[0];
    if (!acctPk) {
      return { ok: false, code: "no-account", message: "No active 0.xyz account found for wallet." };
    }

    const wrapped = await client.fetchAccount(acctPk, true);
    const balances = wrapped.activeBalances;
    const collBal = balances.find((b) => b.bankPk.equals(collBank.address));
    const debtBal = balances.find((b) => b.bankPk.equals(debtBank.address));
    if (!collBal || !debtBal) {
      return { ok: false, code: "no-position", message: "No matching collateral/debt pair in 0.xyz account." };
    }

    const collQty = collBal.computeQuantityUi(collBank);
    const debtQty = debtBal.computeQuantityUi(debtBank);
    const collUi = Number(collQty.assets);
    const debtUi = Number(debtQty.liabilities);
    if (!(collUi > 0) || !(debtUi > 0)) {
      return { ok: false, code: "zero-balance", message: "Position already closed." };
    }

    const slippageBps = Math.max(30, Math.min(350, Number(opts.slippageBps || 100)));
    const collPrice = bankPriceUsd(client, collBank);
    const debtPrice = bankPriceUsd(client, debtBank);
    if (!(collPrice > 0) || !(debtPrice > 0)) {
      return { ok: false, code: "no-oracle", message: "0.xyz oracle price unavailable." };
    }

    // Swap enough collateral to cover 100.8% of debt so repayAll always succeeds cleanly
    const neededCollUi = Math.min(collUi, ((debtUi * debtPrice) / collPrice) * (1 + (slippageBps + 80) / 10_000));
    const swapInAtoms = Math.max(1, Math.floor(neededCollUi * 10 ** collBank.mintDecimals)).toString();
    const q = await quote(collBank.mint.toBase58(), debtBank.mint.toBase58(), swapInAtoms, slippageBps, 24, { noFee: true });
    const swap = await jupSwapInstructionsRaw(q, opts.wallet);

    const wdr = await wrapped.makeWithdrawIx(collBank.address, collUi, true);
    const rep = await wrapped.makeRepayIx(debtBank.address, debtUi * 1.02, true);
    const innerIxs = [...wdr.instructions, ...swap.body, ...rep.instructions];

    const budgetIxs = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1_150_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 150_000 }),
    ];
    const beginIdx = budgetIxs.length;
    const endIdx = beginIdx + 1 + innerIxs.length;

    const remainingBanks = balances
      .filter((b) => !b.bankPk.equals(collBank.address) && !b.bankPk.equals(debtBank.address))
      .map((b) => client.getBank(b.bankPk))
      .filter((b): b is Bank => Boolean(b));

    const [beginFl, endFl, swapAlts, bh] = await Promise.all([
      makeBeginFlashLoanIx(client.program, wrapped.address, endIdx, owner),
      makeEndFlashLoanIx(client.program, wrapped.address, client.group.address, remainingBanks, owner),
      lookupTables(swap.tables),
      rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 4000),
    ]);

    const allIxs = [...budgetIxs, ...beginFl.instructions, ...innerIxs, ...endFl.instructions];
    const alts = [...client.addressLookupTables, ...swapAlts];
    const msg = new TransactionMessage({
      payerKey: owner,
      recentBlockhash: bh.value.blockhash,
      instructions: allIxs,
    }).compileToV0Message(alts);
    const tx = new VersionedTransaction(msg);
    const rawBytes = tx.serialize();
    if (rawBytes.length > 1232) {
      return { ok: false, code: "tx-too-large", message: "0.xyz unwind exceeded 1232 bytes." };
    }
    const b64 = Buffer.from(rawBytes).toString("base64");
    const sim = await rpc<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
      "simulateTransaction",
      [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }],
      8000,
    );
    if (sim?.value?.err !== null) {
      return { ok: false, code: "sim-failed", message: "0.xyz unwind simulation rejected." };
    }
    return {
      ok: true,
      tx: b64,
      bytes: rawBytes.length,
      cuUsed: sim.value.unitsConsumed || 420_000,
      cuLimit: 1_150_000,
      routeLabel: `0.xyz Cross-Margin · ${q.router === "dflow" ? "DFlow JIT" : "Solana DEX"}`,
      summary: "Closed 0.xyz position atomically in 1-TX",
    };
  } catch (e) {
    return { ok: false, code: "p0-unwind-error", message: String((e as Error).message || "0.xyz unwind failed") };
  }
}

export interface P0CollateralBank {
  bank: string;
  mint: string;
  symbol: string;
  decimals: number;
  priceUsd: number;
  assetWeightInit: number;
  supplyApy: number;
  borrowApy: number;
  suppliedUsd: number;
}

/**
 * Lists every standard non-isolated 0.xyz bank eligible as cross-margin collateral
 * (SOL, USDC, JLP, cbBTC, WBTC, JITOSOL, JUPSOL, MSOL, JUP, xStocks, etc.), deduped by mint.
 */
export async function listP0CollateralBanks(): Promise<P0CollateralBank[]> {
  const client = await getP0Client();
  const bestByMint = new Map<string, P0CollateralBank>();
  for (const bank of client.banks) {
    if (!isStandardP0Bank(bank)) continue;
    const aw = Number(bank.config.assetWeightInit);
    if (!(aw > 0)) continue;
    const symbol = resolveP0Symbol(bank);
    if (!symbol) continue;
    const priceUsd = bankPriceUsd(client, bank);
    if (!(priceUsd > 0)) continue;
    const suppliedUsd = Number(computeBankTotalDeposits(bank)) * priceUsd;
    if (suppliedUsd < 10_000) continue;
    const mint = bank.mint.toBase58();
    const prev = bestByMint.get(mint);
    if (prev && prev.suppliedUsd >= suppliedUsd) continue;
    const rates = computeInterestRates(bank);
    bestByMint.set(mint, {
      bank: bank.address.toBase58(),
      mint,
      symbol,
      decimals: bank.mintDecimals,
      priceUsd,
      assetWeightInit: aw,
      supplyApy: Number(rates.lendingRate),
      borrowApy: Number(rates.borrowingRate),
      suppliedUsd,
    });
  }
  return [...bestByMint.values()].sort((a, b) => b.suppliedUsd - a.suppliedUsd);
}

/**
 * Builds a single-TX 0.xyz unified cross-margin Spot -> Collateral deposit or withdraw transaction.
 * Automatically creates the user's non-custodial PDA cross-margin account on first deposit, wraps/unwraps
 * native SOL seamlessly, and verifies the transaction via 1ms local Agave RPC simulation.
 */
export async function buildP0CollateralTx(opts: {
  wallet: string;
  action: "deposit" | "withdraw";
  bankAddress?: string;
  mint?: string;
  amountUi: number;
  withdrawAll?: boolean;
  accountAddress?: string;
}): Promise<
  | { ok: true; tx: string; bytes: number; cuUsed: number; cuLimit: number; routeLabel: string; summary: string }
  | { ok: false; code: string; message: string }
> {
  try {
    const client = await getP0Client();
    const owner = new PublicKey(opts.wallet);
    let bank: Bank | undefined;
    if (opts.bankAddress) {
      bank = client.getBank(new PublicKey(opts.bankAddress));
    }
    if (!bank && opts.mint) {
      const candidates = client.banks.filter((b) => isStandardP0Bank(b) && b.mint.toBase58() === opts.mint);
      candidates.sort((a, b) => Number(computeBankTotalDeposits(b)) - Number(computeBankTotalDeposits(a)));
      bank = candidates[0];
    }
    if (!bank) {
      return { ok: false, code: "no-bank", message: "0.xyz collateral bank not found for this token." };
    }
    const sym = resolveP0Symbol(bank) || bank.mint.toBase58().slice(0, 6);
    const amountUi = Number(opts.amountUi || 0);
    if (opts.action === "deposit" && !(amountUi > 0)) {
      return { ok: false, code: "bad-amount", message: "Enter a positive deposit amount." };
    }
    if (opts.action === "withdraw" && !opts.withdrawAll && !(amountUi > 0)) {
      return { ok: false, code: "bad-amount", message: "Enter a positive withdraw amount." };
    }

    const preIxs: TransactionInstruction[] = [];
    let wrapped;
    const existing = opts.accountAddress
      ? [new PublicKey(opts.accountAddress)]
      : await client.getAccountAddresses(owner).catch(() => [] as PublicKey[]);

    if (existing.length > 0) {
      wrapped = await client.fetchAccount(existing[0], true);
    } else if (opts.action === "deposit") {
      const created = await client.createMarginfiAccountWithProjection(owner);
      wrapped = created.wrappedAccount;
      preIxs.push(created.ix);
    } else {
      return { ok: false, code: "no-account", message: "No active 0.xyz cross-margin account found." };
    }

    let actionIxs: TransactionInstruction[];
    if (opts.action === "deposit") {
      const res = await wrapped.makeDepositIx(bank.address, amountUi);
      actionIxs = res.instructions;
    } else {
      const withdrawAll = Boolean(opts.withdrawAll);
      let safeAmt = amountUi;
      if (!withdrawAll && !(safeAmt > 0)) {
        const bal = wrapped.activeBalances.find((b) => b.bankPk.equals(bank!.address));
        safeAmt = bal ? Number(bal.computeQuantityUi(bank).assets) : 0;
      }
      const res = await wrapped.makeWithdrawIx(bank.address, Math.max(0, safeAmt), withdrawAll);
      actionIxs = res.instructions;
    }

    const budgetIxs = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 120_000 }),
    ];
    const bh = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 4000);
    const allIxs = [...budgetIxs, ...preIxs, ...actionIxs];
    const msg = new TransactionMessage({
      payerKey: owner,
      recentBlockhash: bh.value.blockhash,
      instructions: allIxs,
    }).compileToV0Message(client.addressLookupTables);
    const tx = new VersionedTransaction(msg);
    const rawBytes = tx.serialize();
    if (rawBytes.length > 1232) {
      return { ok: false, code: "tx-too-large", message: "0.xyz collateral transaction exceeded 1232 bytes." };
    }

    const b64 = Buffer.from(rawBytes).toString("base64");
    const sim = await rpc<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
      "simulateTransaction",
      [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }],
      8000,
    );
    if (sim?.value?.err !== null) {
      const log = [...(sim?.value?.logs || []), JSON.stringify(sim?.value?.err)].join(" ");
      if (/insufficient funds|InsufficientFunds/i.test(log)) {
        return { ok: false, code: "low-balance", message: `Insufficient ${sym} balance for deposit.` };
      }
      if (/RiskEngineInitRejected|BadHealth/i.test(log)) {
        return { ok: false, code: "health-guard", message: "Cannot withdraw full amount while cross-margin debt is open." };
      }
      return { ok: false, code: "sim-failed", message: "0.xyz simulation failed: " + log.slice(0, 140) };
    }

    const verb = opts.action === "deposit" ? "Deposited" : "Withdrew";
    return {
      ok: true,
      tx: b64,
      bytes: rawBytes.length,
      cuUsed: sim.value.unitsConsumed || 140_000,
      cuLimit: 450_000,
      routeLabel: "0.xyz Cross-Margin",
      summary: opts.withdrawAll && opts.action === "withdraw"
        ? `Withdrew all ${sym} from 0.xyz Cross-Margin`
        : `${verb} ${amountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${sym} · 0.xyz Cross-Margin`,
    };
  } catch (e) {
    return { ok: false, code: "p0-collateral-error", message: String((e as Error).message || "0.xyz collateral build failed") };
  }
}

export interface P0CrossMarginSummary {
  accountCount: number;
  accounts: {
    address: string;
    totalCollateralUsd: number;
    totalDebtUsd: number;
    equityUsd: number;
    healthRatio: number;
    assets: { bank: string; mint: string; symbol: string; amount: number; usd: number; apy: number }[];
    debts: { bank: string; mint: string; symbol: string; amount: number; usd: number; apy: number }[];
  }[];
}

/** Reads unified 0.xyz cross-margin portfolio summary for Portfolio & Cross-Margin Hub. */
export async function readP0CrossMarginSummary(wallet: string): Promise<P0CrossMarginSummary> {
  const client = await getP0Client();
  const owner = new PublicKey(wallet);
  const addrs = await client.getAccountAddresses(owner).catch(() => [] as PublicKey[]);
  const accounts: P0CrossMarginSummary["accounts"] = [];

  for (const addr of addrs.slice(0, 4)) {
    const wrapped = await client.fetchAccount(addr, true).catch(() => null);
    if (!wrapped) continue;
    const assets: P0CrossMarginSummary["accounts"][number]["assets"] = [];
    const debts: P0CrossMarginSummary["accounts"][number]["debts"] = [];
    let totalColl = 0;
    let totalDebt = 0;

    for (const bal of wrapped.activeBalances) {
      const bank = client.getBank(bal.bankPk);
      if (!bank) continue;
      const price = bankPriceUsd(client, bank);
      const qty = bal.computeQuantityUi(bank);
      const supUi = Number(qty.assets);
      const borUi = Number(qty.liabilities);
      const sym = resolveP0Symbol(bank) || bank.mint.toBase58().slice(0, 6);
      const rates = computeInterestRates(bank);
      if (supUi * price >= 0.25) {
        const usd = supUi * price;
        totalColl += usd;
        assets.push({ bank: bank.address.toBase58(), mint: bank.mint.toBase58(), symbol: sym, amount: supUi, usd, apy: Number(rates.lendingRate) });
      }
      if (borUi * price >= 0.25) {
        const usd = borUi * price;
        totalDebt += usd;
        debts.push({ bank: bank.address.toBase58(), mint: bank.mint.toBase58(), symbol: sym, amount: borUi, usd, apy: Number(rates.borrowingRate) });
      }
    }

    if (totalColl > 0 || totalDebt > 0) {
      const equityUsd = Math.max(0, totalColl - totalDebt);
      const healthRatio = totalDebt > 0 ? totalColl / totalDebt : 99;
      accounts.push({ address: addr.toBase58(), totalCollateralUsd: totalColl, totalDebtUsd: totalDebt, equityUsd, healthRatio, assets, debts });
    }
  }

  return { accountCount: accounts.length, accounts };
}

/** Reads active leveraged positions on 0.xyz and exposes them seamlessly as Prime positions. */
export async function readP0AtomicPositions(wallet: string): Promise<VenuePosition[]> {
  const summary = await readP0CrossMarginSummary(wallet);
  const out: VenuePosition[] = [];

  for (const acct of summary.accounts) {
    if (!(acct.totalCollateralUsd >= 0.5 && acct.totalDebtUsd >= 0.25)) continue;
    const usdcColl = acct.assets.find((a) => a.mint === USDC);
    const usdcDebt = acct.debts.find((d) => d.mint === USDC);

    if (usdcDebt) {
      for (const a of acct.assets) {
        if (a.mint === USDC || !(a.amount > 0)) continue;
        const equity = Math.max(0.01, a.usd - usdcDebt.usd);
        const lev = Math.max(1, a.usd / equity);
        if (lev < 1.05) continue;
        const mark = a.usd / a.amount;
        const liq = mark * (usdcDebt.usd / (a.usd * 0.85));
        const carryYear = a.apy * (a.usd / equity) - usdcDebt.apy * (usdcDebt.usd / equity);
        out.push({
          venue: "jupiter",
          id: `p0:${acct.address}:${a.bank}:${usdcDebt.bank}`,
          market: a.bank,
          symbol: canon(canonicalAtomicPerpSymbol(a.symbol)),
          side: "long",
          sizeUsd: a.usd,
          collateralUsd: equity,
          collateralToken: "USDC",
          entry: null,
          mark,
          liq,
          pnlUsd: null,
          leverage: lev,
          carryYear,
          atomic: {
            protocol: "p0",
            collReserveId: a.bank,
            debtReserveId: usdcDebt.bank,
            accountAddress: acct.address,
          },
        });
      }
    }

    if (usdcColl) {
      for (const d of acct.debts) {
        if (d.mint === USDC || !(d.amount > 0)) continue;
        const equity = Math.max(0.01, usdcColl.usd - d.usd);
        const lev = Math.max(1, d.usd / equity);
        if (lev < 1.05) continue;
        const mark = d.usd / d.amount;
        const liq = mark * ((usdcColl.usd * 0.88) / d.usd);
        const carryYear = usdcColl.apy * (usdcColl.usd / equity) - d.apy * (d.usd / equity);
        out.push({
          venue: "jupiter",
          id: `p0:${acct.address}:${usdcColl.bank}:${d.bank}`,
          market: d.bank,
          symbol: canon(canonicalAtomicPerpSymbol(d.symbol)),
          side: "short",
          sizeUsd: d.usd,
          collateralUsd: equity,
          collateralToken: "USDC",
          entry: null,
          mark,
          liq,
          pnlUsd: null,
          leverage: lev,
          carryYear,
          atomic: {
            protocol: "p0",
            collReserveId: usdcColl.bank,
            debtReserveId: d.bank,
            accountAddress: acct.address,
          },
        });
      }
    }
  }

  return out;
}
