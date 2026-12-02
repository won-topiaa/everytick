import test from "node:test";
import assert from "node:assert/strict";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import {
  KAMINO_ATOMIC_MARKETS,
  KAMINO_LUT_BY_MARKET,
  KAMINO_MAIN_MARKET,
  TOKEN_PROGRAM,
  auditAtomicMultiplyTx,
  canonicalAtomicPerpSymbol,
  computeMultiplyPlan,
  decodeReserveAccount,
  deriveFarmUserState,
  deriveLendingMarketAuthority,
  deriveUserMetadata,
  deriveVanillaObligation,
  ixFlashBorrow,
  ixFlashRepay,
  ixRefreshReserve,
  maxSafeLeverageFor,
  scaledFeeAtoms,
  type DecodedReserve,
} from "./flashmultiply.ts";

test("Kamino PDA derivation matches live mainnet ground truth", () => {
  const wallet = "11111111111111111111111111111111";
  const lma = deriveLendingMarketAuthority(KAMINO_MAIN_MARKET);
  const meta = deriveUserMetadata(wallet);
  const obl = deriveVanillaObligation(wallet, KAMINO_MAIN_MARKET);
  const farmUser = deriveFarmUserState("955xWFhSDcDiUgUr4sBRtCpTLiMd4H5uZLAmgtP3R3sX", obl);

  assert.equal(lma.toBase58(), "9DrvZvyWh1HuAoZxvYWMvkf2XCzryCpGgHqrMjyDWpmo");
  assert.equal(meta.toBase58(), "JZEG1SuTaBDKK3q8GSSQ9fLku7sCKZgaZ8eTZeWwxR5");
  assert.equal(obl.toBase58(), "BvyUea1KzvznRUyAeHE1weLyno8VTHBeXrQmkhRMNZKr");
  assert.equal(farmUser.toBase58(), "4rAvMUWff9hLZcZTCJUr8MvfUwnoYHQKtCyJUW99QkFe");
});

test("scaledFeeAtoms computes exact ceiling for 0.001% Kamino flash loan fee", () => {
  const flashSf = 11_529_215_046_068n; // 0.001% (1e-5 * 2^60)
  // $10,000 USDC = 10_000_000_000 atoms => 0.001% = 100_000 atoms ($0.10)
  assert.equal(scaledFeeAtoms(10_000_000_000n, flashSf), 100_000n);
  // 1 atom rounds up to 1 atom
  assert.equal(scaledFeeAtoms(1n, flashSf), 1n);
  assert.equal(scaledFeeAtoms(10_000_000_000n, 0n), 0n);
});

test("decodeReserveAccount reads all verified offsets from 8624-byte layout", () => {
  const buf = Buffer.alloc(8624);
  const market = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const supply = Keypair.generate().publicKey;
  const fee = Keypair.generate().publicKey;
  const tokProg = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  const collMint = Keypair.generate().publicKey;
  const collSupply = Keypair.generate().publicKey;
  const scope = Keypair.generate().publicKey;

  market.toBuffer().copy(buf, 32);
  mint.toBuffer().copy(buf, 128);
  supply.toBuffer().copy(buf, 160);
  fee.toBuffer().copy(buf, 192);
  buf.writeBigUInt64LE(9n, 272);
  tokProg.toBuffer().copy(buf, 408);
  collMint.toBuffer().copy(buf, 2560);
  collSupply.toBuffer().copy(buf, 2600);
  buf[4872] = 74;
  buf[4873] = 80;
  buf.writeUInt16LE(100, 4874);
  buf.writeBigUInt64LE(125n, 5008);
  buf.writeBigUInt64LE(0n, 4896);
  buf.writeBigUInt64LE(11_529_215_046_068n, 4904);
  scope.toBuffer().copy(buf, 5112);

  const d = decodeReserveAccount("d4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q", buf);
  assert.equal(d.lendingMarket, market.toBase58());
  assert.equal(d.liquidityMint, mint.toBase58());
  assert.equal(d.supplyVault, supply.toBase58());
  assert.equal(d.feeVault, fee.toBase58());
  assert.equal(d.decimals, 9);
  assert.equal(d.loanToValuePct, 74);
  assert.equal(d.liquidationThresholdPct, 80);
  assert.equal(d.borrowFactorPct, 125);
  assert.equal(d.flashLoanFeeSf, 11_529_215_046_068n);
  assert.equal(d.scopeOracle, scope.toBase58());
  assert.equal(d.pythOracle, null);
});

test("computeMultiplyPlan enforces worst-case slippage LTV safety ceiling and borrowFactorPct", () => {
  assert.equal(maxSafeLeverageFor(74, "long", 100), 3.4);
  assert.equal(maxSafeLeverageFor(88, "long", 100), 7.5);
  assert.equal(maxSafeLeverageFor(94, "long", 100), 13.4);
  assert.equal(maxSafeLeverageFor(80, "short", 125), 1.5);
  assert.equal(maxSafeLeverageFor(80, "short", 115), 2.0);

  const longPlan = computeMultiplyPlan({
    side: "long",
    marginUsd: 1000,
    leverage: 3.0,
    slippageBps: 50,
    assetPrice: 100,
    assetDecimals: 9,
    collMaxLtvPct: 74,
    collLiqThresholdPct: 80,
    debtBorrowFactorPct: 100,
    collSupplyApy: 0.035,
    debtBorrowApy: 0.058,
    flashLoanFeeSf: 11_529_215_046_068n,
    originationFeeSf: 0n,
  });
  assert.equal(longPlan.ok, true);
  if (longPlan.ok) {
    assert.equal(longPlan.notionalUsd, 3000);
    assert.equal(longPlan.debtUsd, 2000);
    assert.ok(longPlan.liquidationPrice > 80 && longPlan.liquidationPrice < 85);
    assert.ok(longPlan.borrowAtoms > longPlan.flashBorrowAtoms);
  }

  const shortPlan = computeMultiplyPlan({
    side: "short",
    marginUsd: 1000,
    leverage: 1.4,
    slippageBps: 50,
    assetPrice: 100,
    assetDecimals: 9,
    collMaxLtvPct: 80,
    collLiqThresholdPct: 90,
    debtBorrowFactorPct: 125,
    collSupplyApy: 0.041,
    debtBorrowApy: 0.047,
    flashLoanFeeSf: 11_529_215_046_068n,
    originationFeeSf: 0n,
  });
  assert.equal(shortPlan.ok, true);
  if (shortPlan.ok) {
    assert.equal(shortPlan.notionalUsd, 1400);
    assert.ok(shortPlan.liquidationPrice > 115 && shortPlan.liquidationPrice < 130);
    // Supply APY on 2.4x USDC (9.84%) - Borrow APY on 1.4x SOL (6.58%) = POSITIVE net carry!
    assert.ok(shortPlan.netCarryApy > 0);
  }

  // Excessive leverage rejected
  const badLev = computeMultiplyPlan({
    side: "long",
    marginUsd: 1000,
    leverage: 4.5,
    slippageBps: 50,
    assetPrice: 100,
    assetDecimals: 9,
    collMaxLtvPct: 74,
    collLiqThresholdPct: 80,
    collSupplyApy: 0.03,
    debtBorrowApy: 0.06,
    flashLoanFeeSf: 11_529_215_046_068n,
    originationFeeSf: 0n,
  });
  assert.equal(badLev.ok, false);

  // Micro $1.00 USDC margin plan succeeds seamlessly for CEX-like micro leverage
  const microPlan = computeMultiplyPlan({
    side: "long",
    marginUsd: 1,
    leverage: 2.5,
    slippageBps: 50,
    assetPrice: 60_000,
    assetDecimals: 8,
    collMaxLtvPct: 74,
    collLiqThresholdPct: 80,
    debtBorrowFactorPct: 100,
    collSupplyApy: 0.01,
    debtBorrowApy: 0.05,
    flashLoanFeeSf: 11_529_215_046_068n,
    originationFeeSf: 0n,
  });
  assert.equal(microPlan.ok, true);
  if (microPlan.ok) {
    assert.equal(microPlan.notionalUsd, 2.5);
    assert.ok(microPlan.swapInAtoms === 2_500_000n);
  }
  const subDollar = computeMultiplyPlan({
    side: "long",
    marginUsd: 0.5,
    leverage: 2.0,
    slippageBps: 50,
    assetPrice: 100,
    assetDecimals: 9,
    collMaxLtvPct: 74,
    collLiqThresholdPct: 80,
    collSupplyApy: 0.03,
    debtBorrowApy: 0.06,
    flashLoanFeeSf: 11_529_215_046_068n,
    originationFeeSf: 0n,
  });
  assert.equal(subDollar.ok, false);
});

test("auditAtomicMultiplyTx catches untrusted programs, wrong flash index, duplicate refresh, and sponsor drain", () => {
  const wallet = Keypair.generate().publicKey;
  const sponsor = Keypair.generate().publicKey;
  const lma = deriveLendingMarketAuthority(KAMINO_MAIN_MARKET);
  const res: DecodedReserve = {
    pubkey: Keypair.generate().publicKey.toBase58(),
    lendingMarket: KAMINO_MAIN_MARKET,
    farmCollateral: null,
    farmDebt: null,
    liquidityMint: Keypair.generate().publicKey.toBase58(),
    supplyVault: Keypair.generate().publicKey.toBase58(),
    feeVault: Keypair.generate().publicKey.toBase58(),
    decimals: 6,
    tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    collateralMint: Keypair.generate().publicKey.toBase58(),
    collateralSupplyVault: Keypair.generate().publicKey.toBase58(),
    loanToValuePct: 80,
    liquidationThresholdPct: 90,
    minLiquidationBonusBps: 100,
    borrowFactorPct: 100,
    originationFeeSf: 0n,
    flashLoanFeeSf: 11_529_215_046_068n,
    scopeOracle: Keypair.generate().publicKey.toBase58(),
    switchboardPriceOracle: null,
    switchboardTwapOracle: null,
    pythOracle: null,
  };
  const ata = Keypair.generate().publicKey;

  const validIxs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 380_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }),
    ixFlashBorrow(wallet, lma, res, ata, 1_000_000n),
    ixRefreshReserve(res),
    ixFlashRepay(wallet, lma, res, ata, 1_000_000n, 2),
  ];

  // Clean tx passes
  const pass = auditAtomicMultiplyTx({ wallet: wallet.toBase58(), payer: wallet.toBase58(), instructions: validIxs, serializedBytes: 880, cuLimit: 380_000 });
  assert.equal(pass.ok, true, pass.issues.join("; "));

  // Wrong borrowInstructionIndex fails
  const wrongIdx = [...validIxs.slice(0, 4), ixFlashRepay(wallet, lma, res, ata, 1_000_000n, 1)];
  assert.equal(auditAtomicMultiplyTx({ wallet: wallet.toBase58(), payer: wallet.toBase58(), instructions: wrongIdx, serializedBytes: 880, cuLimit: 380_000 }).ok, false);

  // Excessive (>2) refreshReserve fails
  const dupRefresh = [validIxs[0], validIxs[1], validIxs[2], validIxs[3], ixRefreshReserve(res), ixRefreshReserve(res), ixFlashRepay(wallet, lma, res, ata, 1_000_000n, 2)];
  assert.equal(auditAtomicMultiplyTx({ wallet: wallet.toBase58(), payer: wallet.toBase58(), instructions: dupRefresh, serializedBytes: 900, cuLimit: 380_000 }).ok, false);

  // Untrusted program fails
  const rogue = new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.alloc(0) });
  const withRogue = [validIxs[0], validIxs[1], validIxs[2], rogue, ixFlashRepay(wallet, lma, res, ata, 1_000_000n, 2)];
  assert.equal(auditAtomicMultiplyTx({ wallet: wallet.toBase58(), payer: wallet.toBase58(), instructions: withRogue, serializedBytes: 900, cuLimit: 380_000 }).ok, false);

  // Sponsor referenced in an instruction fails
  const drain = SystemProgram.transfer({ fromPubkey: sponsor, toPubkey: wallet, lamports: 1000 });
  const withDrain = [validIxs[0], validIxs[1], validIxs[2], drain, ixFlashRepay(wallet, lma, res, ata, 1_000_000n, 2)];
  assert.equal(auditAtomicMultiplyTx({ wallet: wallet.toBase58(), payer: sponsor.toBase58(), sponsor: sponsor.toBase58(), instructions: withDrain, serializedBytes: 900, cuLimit: 380_000 }).ok, false);

  // Bounded platform fee transfer passes; excessive SOL transfer (>0.5 SOL) fails
  const treasury = Keypair.generate().publicKey;
  const goodFee = SystemProgram.transfer({ fromPubkey: wallet, toPubkey: treasury, lamports: 200_000 });
  assert.equal(auditAtomicMultiplyTx({ wallet: wallet.toBase58(), payer: wallet.toBase58(), instructions: [...validIxs, goodFee], serializedBytes: 920, cuLimit: 380_000 }).ok, true);
  const badFee = SystemProgram.transfer({ fromPubkey: wallet, toPubkey: treasury, lamports: 600_000_000 });
  assert.equal(auditAtomicMultiplyTx({ wallet: wallet.toBase58(), payer: wallet.toBase58(), instructions: [...validIxs, badFee], serializedBytes: 920, cuLimit: 380_000 }).ok, false);

  // Bounded USDC SPL fallback fee passes; excessive direct SPL transfer (>$250) fails
  const makeSplTransfer = (atoms: bigint) => {
    const data = Buffer.alloc(9);
    data[0] = 3;
    data.writeBigUInt64LE(atoms, 1);
    return new TransactionInstruction({
      programId: new PublicKey(TOKEN_PROGRAM),
      keys: [
        { pubkey: ata, isSigner: false, isWritable: true },
        { pubkey: treasury, isSigner: false, isWritable: true },
        { pubkey: wallet, isSigner: true, isWritable: false },
      ],
      data,
    });
  };
  assert.equal(auditAtomicMultiplyTx({ wallet: wallet.toBase58(), payer: wallet.toBase58(), instructions: [...validIxs, makeSplTransfer(200_000n)], serializedBytes: 920, cuLimit: 380_000 }).ok, true);
  assert.equal(auditAtomicMultiplyTx({ wallet: wallet.toBase58(), payer: wallet.toBase58(), instructions: [...validIxs, makeSplTransfer(300_000_000n)], serializedBytes: 920, cuLimit: 380_000 }).ok, false);
});

test("multi-market Kamino config and canonicalAtomicPerpSymbol cover Main, Altcoins, xStocks, and specialized markets", () => {
  assert.equal(KAMINO_ATOMIC_MARKETS.length, 9);
  for (const m of KAMINO_ATOMIC_MARKETS) {
    assert.equal(KAMINO_LUT_BY_MARKET[m.id], m.lut);
    assert.ok(m.usdcReserve.length >= 32);
  }
  assert.equal(canonicalAtomicPerpSymbol("cbBTC"), "BTC");
  assert.equal(canonicalAtomicPerpSymbol("WETH"), "ETH");
  assert.equal(canonicalAtomicPerpSymbol("BONK"), "BONK");
  assert.equal(canonicalAtomicPerpSymbol("NVDAx"), "NVDA");
  assert.equal(canonicalAtomicPerpSymbol("TSLAx"), "TSLA");
  assert.equal(canonicalAtomicPerpSymbol("SPYx"), "SPY");
  assert.equal(canonicalAtomicPerpSymbol("JLP"), "JLP");
  assert.equal(canonicalAtomicPerpSymbol("PAXG"), "GOLD");
  assert.equal(canonicalAtomicPerpSymbol("tGBP"), "GBPUSD");
  // Short-only reserve (e.g. JUP with asset maxLtv=0) still computes valid safe short leverage against USDC collateral (80% LTV)
  assert.ok(maxSafeLeverageFor(80, "short", 125) >= 1.4);
});
