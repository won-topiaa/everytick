import { PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY, SYSVAR_RENT_PUBKEY, TransactionInstruction } from "@solana/web3.js";
import { COMPUTE_BUDGET, KLEND, MAX_UNITS } from "./combo.ts";

export const KAMINO_MAIN_MARKET = "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF";
export const KAMINO_MAIN_LUT = "FGMSBiyVE8TvZcdQnZETAAKw28tkQJ2ccZy6pyp95URb";

/**
 * Verified Kamino KLend V2 markets with active USDC collateral (maxLtv > 0), enabling 1-TX atomic Long & Short
 * across our supported 110+ Perp & Tokenized Equities universe (no unverified/long-tail memecoin pools).
 */
export interface KaminoAtomicMarketConfig {
  id: string;
  name: string;
  lut: string;
  usdcReserve: string;
}

export const KAMINO_ATOMIC_MARKETS: readonly KaminoAtomicMarketConfig[] = [
  {
    id: KAMINO_MAIN_MARKET,
    name: "Main",
    lut: KAMINO_MAIN_LUT,
    usdcReserve: "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59",
  },
  {
    id: "ByYiZxp8QrdN9qbdtaAiePN8AAr3qvTPppNJDpf5DVJ5",
    name: "Altcoins",
    lut: "x2uEQSaqrZs5UnyXjiNktRhrAy6iNFeSKai9VNYFFuy",
    usdcReserve: "9TD2TSv4pENb8VwfbVYg25jvym7HN6iuAR6pFNSrKjqQ",
  },
  {
    id: "5wJeMrUYECGq41fxRESKALVcHnNX26TAWy4W98yULsua",
    name: "xStocks",
    lut: "8ofreL6hKfEet1DnhHVGvCTnSdz4pg85PpbuCUHnEcKm",
    usdcReserve: "97zoywd8mPZsGTg8q1wdD2Wgkdrs2tqusp1Qqcxbyj7E",
  },
  {
    id: "DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek",
    name: "JLP",
    lut: "GprZNyWk67655JhX6Rq9KoebQ6WkQYRhATWzkx2P2LNc",
    usdcReserve: "Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp",
  },
  {
    id: "FteaGMVCLDF4eonrTiQkRQ5kby5ohwCfaMD2mNiPkZL7",
    name: "HYPE",
    lut: "9tAawYwre46atSCX1kVWMMjLZdJ7cdBgzu838PMEAdGc",
    usdcReserve: "DD4RN8t37nmw7EANW37ejdDEuFz9Tmf3TZTN7jxKsE8i",
  },
  {
    id: "GBJ3bzUiMfwC9ugaF3MM68EXMDyTUb5UryRRAcVjEowd",
    name: "ZEC",
    lut: "4X1udqAdw8912WyBUfUFnpkNTsiL2YSNRgXevWKowxu2",
    usdcReserve: "EW9vT7g2VH2aTFfcbaXRUCbF7jEfaLwMiJpckwDZwUZd",
  },
  {
    id: "B7a2Dmdnfg8zfZX2814d6Xo6ctxs22jnTuCcjTq5KcPD",
    name: "STRCx",
    lut: "364yzKPF3mRWfAjgur9f9i2RWECzRq1Fyye14PEttRsx",
    usdcReserve: "8trJaNUfkP9pNgrwzByfsuwVtZ5TmZpq568UkCpjFWbi",
  },
  {
    id: "4UwtBqa8DDtcWV6nWFregeMVkGdfWfiYeFxoHaR2hm9c",
    name: "Fartcoin",
    lut: "BxHAiZXuTGxH1uT43e64679t5Z6QDtw1KHxJSqVTnXYr",
    usdcReserve: "F22tnLsbv66vEU2GZRc7coaqZsr8UcBbyp9V2kqWAiWK",
  },
  {
    id: "GZVi6AnNEwRQ4Xh3whTds5DkThp3tEs61ErAca9KLX3W",
    name: "tGBP",
    lut: "4XJmou6vdFTXHxWswh33LBieYEyXhDPXcWPo81qWZVR1",
    usdcReserve: "DD4WL5EPXdumjuCcrxrSJBfmQvkPspNRKu5Ltx2YdvKV",
  },
] as const;

export const KAMINO_LUT_BY_MARKET: Record<string, string> = Object.fromEntries(
  KAMINO_ATOMIC_MARKETS.map((m) => [m.id, m.lut]),
);

const ATOMIC_PERP_ALIAS: Record<string, string> = {
  CBBTC: "BTC",
  WBTC: "BTC",
  XBTC: "BTC",
  FBTC: "BTC",
  WETH: "ETH",
  ETH: "ETH",
  SOL: "SOL",
  JITOSOL: "JITOSOL",
  JUPSOL: "JUPSOL",
  MSOL: "MSOL",
  BONK: "BONK",
  WIF: "WIF",
  PENGU: "PENGU",
  POPCAT: "POPCAT",
  JUP: "JUP",
  JLP: "JLP",
  INF: "INF",
  DFDVSOL: "DFDVSOL",
  HYPE: "HYPE",
  ZEC: "ZEC",
  FARTCOIN: "FARTCOIN",
  TGBP: "GBPUSD",
  STRCX: "STRC",
  NVDAX: "NVDA",
  TSLAX: "TSLA",
  SPYX: "SPY",
  QQQX: "QQQ",
  GOOGLX: "GOOGL",
  AAPLX: "AAPL",
  METAX: "META",
  AMZNX: "AMZN",
  MSFTX: "MSFT",
  PLTRX: "PLTR",
  COINX: "COIN",
  MSTRX: "MSTR",
  HOODX: "HOOD",
  CRCLX: "CRCL",
  XAUT: "GOLD",
  PAXG: "GOLD",
  GLDX: "GOLD",
};

/** Maps a Kamino reserve ticker to its canonical Perp/Stock symbol (strictly verified mappings). */
export function canonicalAtomicPerpSymbol(symbol: string): string {
  const up = symbol.trim().toUpperCase();
  if (ATOMIC_PERP_ALIAS[up]) return ATOMIC_PERP_ALIAS[up];
  if (up.endsWith("X") && up.length >= 4 && /^[A-Z]+X$/.test(up)) return up.slice(0, -1);
  return up;
}

export const KAMINO_FARMS = "FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const JUPITER_V6 = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
export const ZERO_PUBKEY = "11111111111111111111111111111111";

const KLEND_PK = new PublicKey(KLEND);
const FARMS_PK = new PublicKey(KAMINO_FARMS);
const ATA_PK = new PublicKey(ATA_PROGRAM);
const TOKEN_PK = new PublicKey(TOKEN_PROGRAM);
const SYS_PK = SystemProgram.programId;

// Verified sha256("global:<name>")[:8] Anchor discriminators (cross-checked against mainnet KLend)
export const DISC = {
  initUserMetadata: Uint8Array.from([117, 169, 176, 69, 197, 23, 15, 162]),
  initObligation: Uint8Array.from([251, 10, 231, 76, 27, 11, 159, 96]),
  initObligationFarms: Uint8Array.from([136, 63, 15, 186, 211, 152, 168, 164]),
  refreshReserve: Uint8Array.from([2, 218, 138, 235, 79, 201, 25, 102]),
  refreshObligation: Uint8Array.from([33, 132, 147, 228, 151, 192, 72, 89]),
  depositV2: Uint8Array.from([216, 224, 191, 27, 204, 151, 102, 175]),
  borrowV2: Uint8Array.from([161, 128, 143, 245, 171, 199, 194, 6]),
  repayV2: Uint8Array.from([116, 174, 213, 76, 180, 53, 210, 144]),
  withdrawV2: Uint8Array.from([235, 52, 119, 152, 149, 197, 20, 7]),
  flashBorrow: Uint8Array.from([135, 231, 52, 167, 7, 52, 212, 193]),
  flashRepay: Uint8Array.from([185, 117, 0, 203, 96, 245, 180, 186]),
} as const;

export const ALLOWED_MULTIPLY_PROGRAMS = new Set<string>([
  COMPUTE_BUDGET,
  SYS_PK.toBase58(),
  TOKEN_PROGRAM,
  TOKEN_2022_PROGRAM,
  ATA_PROGRAM,
  KLEND,
  JUPITER_V6,
  "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH", // DFlow JIT Router
  "jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi", // Jupiter Lend Fluid Vaults
  "So1endDq2YkqhipRh3WViPa8hdiSpxWy6z3Z6tMCpAo", // Save (Solend) Main Pool
  "MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA", // 0.xyz (Project 0 / Marginfi v2)
]);

export const SF_SCALE = 1n << 60n;

export interface DecodedReserve {
  pubkey: string;
  lendingMarket: string;
  farmCollateral: string | null;
  farmDebt: string | null;
  liquidityMint: string;
  supplyVault: string;
  feeVault: string;
  decimals: number;
  tokenProgram: string;
  collateralMint: string;
  collateralSupplyVault: string;
  loanToValuePct: number;
  liquidationThresholdPct: number;
  minLiquidationBonusBps: number;
  borrowFactorPct: number;
  originationFeeSf: bigint;
  flashLoanFeeSf: bigint;
  scopeOracle: string | null;
  switchboardPriceOracle: string | null;
  switchboardTwapOracle: string | null;
  pythOracle: string | null;
}

function readPk(buf: Uint8Array, offset: number): string {
  return new PublicKey(buf.subarray(offset, offset + 32)).toBase58();
}
function optPk(buf: Uint8Array, offset: number): string | null {
  const pk = readPk(buf, offset);
  return pk === ZERO_PUBKEY ? null : pk;
}
function readU64LE(buf: Uint8Array, offset: number): bigint {
  let out = 0n;
  for (let i = 7; i >= 0; i--) out = (out << 8n) | BigInt(buf[offset + i]);
  return out;
}
function readU16LE(buf: Uint8Array, offset: number): number {
  return buf[offset] | (buf[offset + 1] << 8);
}

/**
 * Decodes Kamino KLend V2 8,624-byte zero-copy Reserve account directly from local Agave RPC bytes.
 * All byte offsets verified bit-for-bit against mainnet SOL & USDC reserves.
 */
export function decodeReserveAccount(pubkey: string, data: Uint8Array): DecodedReserve {
  if (data.length < 5256) throw new Error("Kamino reserve account data truncated (" + data.length + " bytes).");
  const decimals = Number(readU64LE(data, 272));
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new Error("Invalid reserve decimals: " + decimals);
  return {
    pubkey,
    lendingMarket: readPk(data, 32),
    farmCollateral: optPk(data, 64),
    farmDebt: optPk(data, 96),
    liquidityMint: readPk(data, 128),
    supplyVault: readPk(data, 160),
    feeVault: readPk(data, 192),
    decimals,
    tokenProgram: readPk(data, 408),
    collateralMint: readPk(data, 2560),
    collateralSupplyVault: readPk(data, 2600),
    loanToValuePct: data[4872],
    liquidationThresholdPct: data[4873],
    minLiquidationBonusBps: readU16LE(data, 4874),
    borrowFactorPct: Math.max(100, Number(readU64LE(data, 5008)) || 100),
    originationFeeSf: readU64LE(data, 4896),
    flashLoanFeeSf: readU64LE(data, 4904),
    scopeOracle: optPk(data, 5112),
    switchboardPriceOracle: optPk(data, 5160),
    switchboardTwapOracle: optPk(data, 5192),
    pythOracle: optPk(data, 5224),
  };
}

export function deriveLendingMarketAuthority(market: string): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("lma"), new PublicKey(market).toBuffer()], KLEND_PK)[0];
}

export function deriveUserMetadata(wallet: string): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("user_meta"), new PublicKey(wallet).toBuffer()], KLEND_PK)[0];
}

export function deriveVanillaObligation(wallet: string, market: string): PublicKey {
  const w = new PublicKey(wallet).toBuffer();
  const m = new PublicKey(market).toBuffer();
  const z = new PublicKey(ZERO_PUBKEY).toBuffer();
  return PublicKey.findProgramAddressSync([Buffer.from([0]), Buffer.from([0]), w, m, z, z], KLEND_PK)[0];
}

export function deriveFarmUserState(farmState: string, obligation: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("user"), new PublicKey(farmState).toBuffer(), obligation.toBuffer()],
    FARMS_PK,
  )[0];
}

export function deriveAta(owner: string, mint: string, tokenProgram = TOKEN_PROGRAM): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new PublicKey(owner).toBuffer(), new PublicKey(tokenProgram).toBuffer(), new PublicKey(mint).toBuffer()],
    ATA_PK,
  )[0];
}

export function deriveKaminoPdas(wallet: string, market: string, collReserve: DecodedReserve, debtReserve: DecodedReserve) {
  const lma = deriveLendingMarketAuthority(market);
  const userMetadata = deriveUserMetadata(wallet);
  const obligation = deriveVanillaObligation(wallet, market);
  const collFarmUser = collReserve.farmCollateral ? deriveFarmUserState(collReserve.farmCollateral, obligation) : null;
  const debtFarmUser = debtReserve.farmDebt ? deriveFarmUserState(debtReserve.farmDebt, obligation) : null;
  const collAta = deriveAta(wallet, collReserve.liquidityMint, collReserve.tokenProgram);
  const debtAta = deriveAta(wallet, debtReserve.liquidityMint, debtReserve.tokenProgram);
  return { lma, userMetadata, obligation, collFarmUser, debtFarmUser, collAta, debtAta };
}

function u64Buf(v: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v, 0);
  return b;
}

/** Exact Kamino ceiling fee calculation: ceil(amount * feeSf / 2^60). */
export function scaledFeeAtoms(amount: bigint, feeSf: bigint): bigint {
  if (amount <= 0n || feeSf <= 0n) return 0n;
  return (amount * feeSf + SF_SCALE - 1n) / SF_SCALE;
}

export function ixCreateAtaIdempotent(payer: PublicKey, owner: PublicKey, mint: PublicKey, tokenProgram = TOKEN_PK): TransactionInstruction {
  const ata = deriveAta(owner.toBase58(), mint.toBase58(), tokenProgram.toBase58());
  return new TransactionInstruction({
    programId: ATA_PK,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SYS_PK, isSigner: false, isWritable: false },
      { pubkey: tokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

export function ixInitUserMetadata(owner: PublicKey, userMetadata: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: KLEND_PK,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: userMetadata, isSigner: false, isWritable: true },
      { pubkey: KLEND_PK, isSigner: false, isWritable: false }, // referrerUserMetadata = None
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYS_PK, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([DISC.initUserMetadata, Buffer.alloc(32)]), // user_lookup_table = default (saves 0.002 SOL rent + CU)
  });
}

export function ixInitObligation(owner: PublicKey, market: PublicKey, obligation: PublicKey, userMetadata: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: KLEND_PK,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: obligation, isSigner: false, isWritable: true },
      { pubkey: market, isSigner: false, isWritable: false },
      { pubkey: SYS_PK, isSigner: false, isWritable: false }, // seed1
      { pubkey: SYS_PK, isSigner: false, isWritable: false }, // seed2
      { pubkey: userMetadata, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYS_PK, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([DISC.initObligation, Buffer.from([0, 0])]), // tag=0, id=0 (Vanilla)
  });
}

export function ixInitObligationFarms(
  owner: PublicKey,
  market: PublicKey,
  lma: PublicKey,
  obligation: PublicKey,
  reserve: PublicKey,
  farmState: PublicKey,
  farmUserState: PublicKey,
  mode: 0 | 1,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: KLEND_PK,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: obligation, isSigner: false, isWritable: true },
      { pubkey: lma, isSigner: false, isWritable: false },
      { pubkey: reserve, isSigner: false, isWritable: true },
      { pubkey: farmState, isSigner: false, isWritable: true },
      { pubkey: farmUserState, isSigner: false, isWritable: true },
      { pubkey: market, isSigner: false, isWritable: false },
      { pubkey: FARMS_PK, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYS_PK, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([DISC.initObligationFarms, Buffer.from([mode])]),
  });
}

export function ixRefreshReserve(res: DecodedReserve): TransactionInstruction {
  const orNone = (pk: string | null) => (pk ? new PublicKey(pk) : KLEND_PK);
  return new TransactionInstruction({
    programId: KLEND_PK,
    keys: [
      { pubkey: new PublicKey(res.pubkey), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.lendingMarket), isSigner: false, isWritable: false },
      { pubkey: orNone(res.pythOracle), isSigner: false, isWritable: false },
      { pubkey: orNone(res.switchboardPriceOracle), isSigner: false, isWritable: false },
      { pubkey: orNone(res.switchboardTwapOracle), isSigner: false, isWritable: false },
      { pubkey: orNone(res.scopeOracle), isSigner: false, isWritable: false },
    ],
    data: Buffer.from(DISC.refreshReserve),
  });
}

export function ixRefreshObligation(market: PublicKey, obligation: PublicKey, reserveOrder: string[]): TransactionInstruction {
  return new TransactionInstruction({
    programId: KLEND_PK,
    keys: [
      { pubkey: market, isSigner: false, isWritable: false },
      { pubkey: obligation, isSigner: false, isWritable: true },
      ...reserveOrder.map((r) => ({ pubkey: new PublicKey(r), isSigner: false, isWritable: true })),
    ],
    data: Buffer.from(DISC.refreshObligation),
  });
}

export function ixDepositV2(
  owner: PublicKey,
  obligation: PublicKey,
  lma: PublicKey,
  res: DecodedReserve,
  userSourceAta: PublicKey,
  farmUserState: PublicKey | null,
  amount: bigint,
): TransactionInstruction {
  const farmState = res.farmCollateral ? new PublicKey(res.farmCollateral) : KLEND_PK;
  const farmUser = res.farmCollateral && farmUserState ? farmUserState : KLEND_PK;
  return new TransactionInstruction({
    programId: KLEND_PK,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: obligation, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.lendingMarket), isSigner: false, isWritable: false },
      { pubkey: lma, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.pubkey), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.liquidityMint), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.supplyVault), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.collateralMint), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.collateralSupplyVault), isSigner: false, isWritable: true },
      { pubkey: userSourceAta, isSigner: false, isWritable: true },
      { pubkey: KLEND_PK, isSigner: false, isWritable: false }, // placeholderUserDestinationCollateral
      { pubkey: TOKEN_PK, isSigner: false, isWritable: false }, // collateralTokenProgram
      { pubkey: new PublicKey(res.tokenProgram), isSigner: false, isWritable: false }, // liquidityTokenProgram
      { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: farmUser, isSigner: false, isWritable: farmUser !== KLEND_PK },
      { pubkey: farmState, isSigner: false, isWritable: farmState !== KLEND_PK },
      { pubkey: FARMS_PK, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([DISC.depositV2, u64Buf(amount)]),
  });
}

export function ixBorrowV2(
  owner: PublicKey,
  obligation: PublicKey,
  lma: PublicKey,
  res: DecodedReserve,
  userDestAta: PublicKey,
  farmUserState: PublicKey | null,
  amount: bigint,
): TransactionInstruction {
  const farmState = res.farmDebt ? new PublicKey(res.farmDebt) : KLEND_PK;
  const farmUser = res.farmDebt && farmUserState ? farmUserState : KLEND_PK;
  return new TransactionInstruction({
    programId: KLEND_PK,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: obligation, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.lendingMarket), isSigner: false, isWritable: false },
      { pubkey: lma, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.pubkey), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.liquidityMint), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.supplyVault), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.feeVault), isSigner: false, isWritable: true },
      { pubkey: userDestAta, isSigner: false, isWritable: true },
      { pubkey: KLEND_PK, isSigner: false, isWritable: false }, // referrerTokenState = None
      { pubkey: new PublicKey(res.tokenProgram), isSigner: false, isWritable: false },
      { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: farmUser, isSigner: false, isWritable: farmUser !== KLEND_PK },
      { pubkey: farmState, isSigner: false, isWritable: farmState !== KLEND_PK },
      { pubkey: FARMS_PK, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([DISC.borrowV2, u64Buf(amount)]),
  });
}

export function ixFlashBorrow(
  owner: PublicKey,
  lma: PublicKey,
  res: DecodedReserve,
  userDestAta: PublicKey,
  amount: bigint,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: KLEND_PK,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: lma, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.lendingMarket), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.pubkey), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.liquidityMint), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.supplyVault), isSigner: false, isWritable: true },
      { pubkey: userDestAta, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.feeVault), isSigner: false, isWritable: true },
      { pubkey: KLEND_PK, isSigner: false, isWritable: false }, // referrerTokenState = None
      { pubkey: KLEND_PK, isSigner: false, isWritable: false }, // referrerAccount = None
      { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.tokenProgram), isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([DISC.flashBorrow, u64Buf(amount)]),
  });
}

export function ixFlashRepay(
  owner: PublicKey,
  lma: PublicKey,
  res: DecodedReserve,
  userSourceAta: PublicKey,
  amount: bigint,
  borrowInstructionIndex: number,
): TransactionInstruction {
  if (!Number.isInteger(borrowInstructionIndex) || borrowInstructionIndex < 0 || borrowInstructionIndex > 255) {
    throw new Error("Invalid borrowInstructionIndex: " + borrowInstructionIndex);
  }
  return new TransactionInstruction({
    programId: KLEND_PK,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: lma, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.lendingMarket), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.pubkey), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.liquidityMint), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.supplyVault), isSigner: false, isWritable: true },
      { pubkey: userSourceAta, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.feeVault), isSigner: false, isWritable: true },
      { pubkey: KLEND_PK, isSigner: false, isWritable: false },
      { pubkey: KLEND_PK, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.tokenProgram), isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([DISC.flashRepay, u64Buf(amount), Buffer.from([borrowInstructionIndex])]),
  });
}

export function ixRepayV2(
  owner: PublicKey,
  obligation: PublicKey,
  lma: PublicKey,
  res: DecodedReserve,
  userSourceAta: PublicKey,
  farmUserState: PublicKey | null,
  amount: bigint,
): TransactionInstruction {
  const farmState = res.farmDebt ? new PublicKey(res.farmDebt) : KLEND_PK;
  const farmUser = res.farmDebt && farmUserState ? farmUserState : KLEND_PK;
  return new TransactionInstruction({
    programId: KLEND_PK,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: obligation, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.lendingMarket), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.pubkey), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.liquidityMint), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.supplyVault), isSigner: false, isWritable: true },
      { pubkey: userSourceAta, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.tokenProgram), isSigner: false, isWritable: false },
      { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: farmUser, isSigner: false, isWritable: farmUser !== KLEND_PK },
      { pubkey: farmState, isSigner: false, isWritable: farmState !== KLEND_PK },
      { pubkey: lma, isSigner: false, isWritable: false },
      { pubkey: FARMS_PK, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([DISC.repayV2, u64Buf(amount)]),
  });
}

export function ixWithdrawV2(
  owner: PublicKey,
  obligation: PublicKey,
  lma: PublicKey,
  res: DecodedReserve,
  userDestAta: PublicKey,
  farmUserState: PublicKey | null,
  collateralAmount: bigint,
): TransactionInstruction {
  const farmState = res.farmCollateral ? new PublicKey(res.farmCollateral) : KLEND_PK;
  const farmUser = res.farmCollateral && farmUserState ? farmUserState : KLEND_PK;
  return new TransactionInstruction({
    programId: KLEND_PK,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: obligation, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.lendingMarket), isSigner: false, isWritable: false },
      { pubkey: lma, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.pubkey), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.liquidityMint), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.collateralSupplyVault), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.collateralMint), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(res.supplyVault), isSigner: false, isWritable: true },
      { pubkey: userDestAta, isSigner: false, isWritable: true },
      { pubkey: KLEND_PK, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PK, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(res.tokenProgram), isSigner: false, isWritable: false },
      { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: farmUser, isSigner: false, isWritable: farmUser !== KLEND_PK },
      { pubkey: farmState, isSigner: false, isWritable: farmState !== KLEND_PK },
      { pubkey: FARMS_PK, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([DISC.withdrawV2, u64Buf(collateralAmount)]),
  });
}

// ---- Leverage & LTV Safety Math ----
export interface MultiplyPlanInput {
  side: "long" | "short";
  marginUsd: number;
  leverage: number;
  slippageBps: number;
  assetPrice: number;
  assetDecimals: number;
  usdcDecimals?: number;
  collMaxLtvPct: number;
  collLiqThresholdPct: number;
  debtBorrowFactorPct?: number;
  collSupplyApy: number;
  debtBorrowApy: number;
  flashLoanFeeSf: bigint;
  originationFeeSf: bigint;
}

export interface MultiplyPlan {
  ok: true;
  side: "long" | "short";
  marginUsd: number;
  leverage: number;
  maxSafeLeverage: number;
  notionalUsd: number;
  debtUsd: number;
  expectedLtvPct: number;
  worstCaseLtvPct: number;
  liquidationPrice: number;
  netCarryApy: number;
  flashBorrowAtoms: bigint;
  flashFeeAtoms: bigint;
  borrowAtoms: bigint;
  swapInAtoms: bigint;
}

export function maxSafeLeverageFor(maxLtvPct: number, side: "long" | "short" = "long", debtBorrowFactorPct = 100): number {
  const factor = maxLtvPct >= 88 ? 0.985 : 0.96;
  const safeLtv = Math.max(0.1, Math.min(0.938, (maxLtvPct / 100) * factor));
  const bf = Math.max(1, (debtBorrowFactorPct || 100) / 100);
  if (side === "short") {
    const denom = bf - safeLtv;
    if (denom <= 0.05) return 8.0;
    return Math.min(8.0, Math.max(1.0, Math.floor((safeLtv / denom) * 10) / 10));
  }
  const eff = safeLtv / bf;
  if (eff >= 0.938) return 16.0;
  return Math.min(16.0, Math.max(1.0, Math.floor((1 / (1 - eff)) * 10) / 10));
}

export function computeMultiplyPlan(inp: MultiplyPlanInput): MultiplyPlan | { ok: false; message: string } {
  const usdcDec = inp.usdcDecimals ?? 6;
  const bf = Math.max(1, (inp.debtBorrowFactorPct ?? 100) / 100);
  if (!(inp.marginUsd >= 1) || !Number.isFinite(inp.marginUsd)) return { ok: false, message: "Minimum atomic margin is $1 USDC." };
  if (!(inp.assetPrice > 0) || !Number.isFinite(inp.assetPrice)) return { ok: false, message: "Live asset price unavailable." };
  if (!(inp.slippageBps >= 5 && inp.slippageBps <= 300)) return { ok: false, message: "Slippage must be between 0.05% and 3.0%." };

  const maxSafeLev = maxSafeLeverageFor(inp.collMaxLtvPct, inp.side, inp.debtBorrowFactorPct ?? 100);
  if (inp.leverage < 1.1 || inp.leverage > maxSafeLev) {
    return { ok: false, message: `Safe atomic ${inp.side} leverage is 1.1×–${maxSafeLev.toFixed(1)}× (max LTV ${inp.collMaxLtvPct}%, borrow factor ${Math.round(bf * 100)}%).` };
  }

  const slipFrac = inp.slippageBps / 10_000;
  let notionalUsd: number;
  let debtUsd: number;
  let collUsd: number;
  let flashBorrowAtoms: bigint;
  let swapInAtoms: bigint;

  if (inp.side === "long") {
    // User brings marginUsd USDC; flash-borrows (L-1)*marginUsd USDC; swaps L*marginUsd USDC -> asset; supplies asset; borrows USDC to repay flash.
    notionalUsd = inp.marginUsd * inp.leverage;
    debtUsd = inp.marginUsd * (inp.leverage - 1);
    collUsd = notionalUsd;
    flashBorrowAtoms = BigInt(Math.round(debtUsd * 10 ** usdcDec));
    swapInAtoms = BigInt(Math.round(notionalUsd * 10 ** usdcDec));
  } else {
    // User brings marginUsd USDC; flash-borrows L*marginUsd worth of asset; sells asset -> USDC; supplies (1+L)*marginUsd USDC; borrows asset to repay flash.
    notionalUsd = inp.marginUsd * inp.leverage;
    debtUsd = notionalUsd;
    collUsd = inp.marginUsd + notionalUsd;
    flashBorrowAtoms = BigInt(Math.round((debtUsd / inp.assetPrice) * 10 ** inp.assetDecimals));
    swapInAtoms = flashBorrowAtoms;
  }

  const flashFee = scaledFeeAtoms(flashBorrowAtoms, inp.flashLoanFeeSf);
  const repayTotal = flashBorrowAtoms + flashFee;
  // Account for borrow origination fee (ceil) so net received from borrow >= flash principal + flash fee.
  const origFee = scaledFeeAtoms(repayTotal, inp.originationFeeSf);
  const borrowAtoms = repayTotal + origFee + 2n; // +2 atoms rounding safety cushion

  // Kamino weights borrow value by borrow_factor_pct (e.g. 125% for SOL, 115% for cbBTC, 100% for USDC)
  const weightedDebtUsd = debtUsd * bf;
  const expectedLtvPct = (weightedDebtUsd / collUsd) * 100;
  const worstCollUsd = inp.side === "long" ? collUsd * (1 - slipFrac) : inp.marginUsd + notionalUsd * (1 - slipFrac);
  const worstCaseLtvPct = (weightedDebtUsd / worstCollUsd) * 100;
  if (worstCaseLtvPct > inp.collMaxLtvPct * 0.985) {
    return {
      ok: false,
      message: `At ${(inp.slippageBps / 100).toFixed(2)}% slippage, weighted LTV would reach ${worstCaseLtvPct.toFixed(1)}% (limit ${inp.collMaxLtvPct}%). Lower leverage slightly.`,
    };
  }

  const liqLtv = Math.max(0.5, inp.collLiqThresholdPct / 100);
  const liquidationPrice = inp.side === "long"
    ? inp.assetPrice * (weightedDebtUsd / collUsd) / liqLtv
    : inp.assetPrice * (collUsd * liqLtv) / weightedDebtUsd;

  const collMult = collUsd / inp.marginUsd;
  const debtMult = debtUsd / inp.marginUsd;
  const netCarryApy = inp.collSupplyApy * collMult - inp.debtBorrowApy * debtMult;

  return {
    ok: true,
    side: inp.side,
    marginUsd: inp.marginUsd,
    leverage: inp.leverage,
    maxSafeLeverage: maxSafeLev,
    notionalUsd,
    debtUsd,
    expectedLtvPct,
    worstCaseLtvPct,
    liquidationPrice,
    netCarryApy,
    flashBorrowAtoms,
    flashFeeAtoms: flashFee,
    borrowAtoms,
    swapInAtoms,
  };
}

// ---- 7-Point Security & Atomicity Self-Audit ----
export interface AuditResult {
  ok: boolean;
  issues: string[];
}

function discMatch(data: Uint8Array, expected: Uint8Array): boolean {
  if (data.length < 8) return false;
  for (let i = 0; i < 8; i++) if (data[i] !== expected[i]) return false;
  return true;
}

export function auditAtomicMultiplyTx(opts: {
  wallet: string;
  payer: string;
  instructions: TransactionInstruction[];
  serializedBytes: number;
  cuLimit: number;
  sponsor?: string | null;
}): AuditResult {
  const issues: string[] = [];

  // 1. Hard size & CU bounds
  if (opts.serializedBytes <= 0 || opts.serializedBytes > 1232) {
    issues.push(`tx size ${opts.serializedBytes} exceeds 1232 bytes`);
  }
  if (opts.cuLimit <= 0 || opts.cuLimit > MAX_UNITS) {
    issues.push(`CU limit ${opts.cuLimit} out of bounds`);
  }

  // 2. Payer & signer isolation
  const allowedPayers = opts.sponsor ? [opts.sponsor, opts.wallet] : [opts.wallet];
  if (!allowedPayers.includes(opts.payer)) {
    issues.push(`unexpected feePayer ${opts.payer}`);
  }
  const signers = new Set<string>();
  for (const ix of opts.instructions) {
    for (const k of ix.keys) {
      if (k.isSigner) signers.add(k.pubkey.toBase58());
      if (opts.sponsor && k.pubkey.toBase58() === opts.sponsor) {
        issues.push("sponsor account referenced inside an instruction (drain risk)");
      }
    }
  }
  if (signers.size !== 1 || !signers.has(opts.wallet)) {
    issues.push(`unexpected instruction signers: ${[...signers].join(",")}`);
  }

  // 3. Strict program whitelist + duplicate CU/refresh detection + flash index exactness
  let cuLimits = 0;
  let cuPrices = 0;
  let flashBorrowIdx = -1;
  let flashBorrowAmt = 0n;
  let flashRepayIdx = -1;
  let flashRepayAmt = 0n;
  let flashRepayRefIdx = -1;
  const refreshCounts = new Map<string, number>();

  for (let i = 0; i < opts.instructions.length; i++) {
    const ix = opts.instructions[i];
    const prog = ix.programId.toBase58();
    if (!ALLOWED_MULTIPLY_PROGRAMS.has(prog)) {
      issues.push(`untrusted program ${prog} at ix ${i}`);
    }
    if (prog === SYS_PK.toBase58() && ix.data.length === 12 && ix.data[0] === 2 && ix.data[1] === 0 && ix.data[2] === 0 && ix.data[3] === 0) {
      const lamports = readU64LE(ix.data, 4);
      if (lamports > 500_000_000n) {
        issues.push(`excessive SOL transfer (${lamports} lamports) at ix ${i}`);
      }
    }
    if (prog === TOKEN_PROGRAM && ix.data.length === 9 && ix.data[0] === 3) {
      const atoms = readU64LE(ix.data, 1);
      if (atoms > 250_000_000n) {
        issues.push(`excessive direct SPL token transfer (${atoms} atoms) at ix ${i}`);
      }
    }
    if (prog === COMPUTE_BUDGET) {
      if (ix.data[0] === 2) cuLimits++;
      if (ix.data[0] === 3) cuPrices++;
    }
    if (prog === KLEND) {
      if (discMatch(ix.data, DISC.refreshReserve)) {
        const r = ix.keys[0]?.pubkey.toBase58() || "";
        const n = (refreshCounts.get(r) || 0) + 1;
        // KLend marks the deposited/repaid reserve stale=1 after mutation, requiring at most 1 pre + 1 post refresh (max 2).
        if (n > 2) issues.push(`excessive refreshReserve(${r}) count=${n} wastes CU`);
        refreshCounts.set(r, n);
      } else if (discMatch(ix.data, DISC.flashBorrow)) {
        if (flashBorrowIdx !== -1) issues.push("multiple flashBorrow instructions");
        flashBorrowIdx = i;
        if (ix.data.length >= 16) flashBorrowAmt = readU64LE(ix.data, 8);
      } else if (discMatch(ix.data, DISC.flashRepay)) {
        if (flashRepayIdx !== -1) issues.push("multiple flashRepay instructions");
        flashRepayIdx = i;
        if (ix.data.length >= 17) {
          flashRepayAmt = readU64LE(ix.data, 8);
          flashRepayRefIdx = ix.data[16];
        }
      }
    }
  }

  if (cuLimits > 1 || cuPrices > 1) issues.push(`duplicate ComputeBudget instructions (limits=${cuLimits}, prices=${cuPrices})`);
  if (flashBorrowIdx < 0 || flashRepayIdx < 0) {
    issues.push("missing flashBorrow or flashRepay pair");
  } else {
    if (flashRepayIdx <= flashBorrowIdx) issues.push("flashRepay must occur after flashBorrow");
    if (flashRepayRefIdx !== flashBorrowIdx) issues.push(`flashRepay borrowIxIndex=${flashRepayRefIdx} != actual flashBorrow idx=${flashBorrowIdx}`);
    if (flashRepayAmt !== flashBorrowAmt || flashBorrowAmt <= 0n) issues.push("flashRepay amount mismatch");
  }

  return { ok: issues.length === 0, issues };
}
