import test from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import {
  SAVE_MAIN_MARKET,
  decodeSaveObligation,
  jupLendMaxLongLeverage,
  mergeMultiPoolMarkets,
  netCarryApyFor,
  p0MaxLeverage,
  rankLendPools,
  saveMaxLeverage,
  type LendPoolCandidate,
} from "./lend-router.ts";

function makePool(overrides: Partial<LendPoolCandidate>): LendPoolCandidate {
  return {
    venue: "kamino",
    poolId: "kamino:sol",
    reserveId: "d4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q",
    usdcReserveId: "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59",
    market: "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF",
    marketName: "Main",
    symbol: "SOL",
    perpSymbol: "SOL",
    mint: "So11111111111111111111111111111111111111112",
    decimals: 9,
    priceUsd: 73,
    maxLtvPct: 74,
    liqThresholdPct: 80,
    borrowFactorPct: 125,
    maxLongLeverage: 3.1,
    maxShortLeverage: 1.4,
    canLong: true,
    canShort: true,
    supplyApy: 0.032,
    borrowApy: 0.0472,
    usdcSupplyApy: 0.041,
    usdcBorrowApy: 0.058,
    suppliedUsd: 180_000_000,
    availBorrowUsd: 23_000_000,
    availUsdcUsd: 20_000_000,
    flashFeeBps: 0.1,
    ...overrides,
  };
}

test("rankLendPools selects Jupiter Lend for 4x SOL Long and Save for 1.6x/cheaper SOL Short", () => {
  const kaminoSol = makePool({ venue: "kamino" });
  const jupSol = makePool({
    venue: "juplend",
    poolId: "juplend:1",
    vaultId: 1,
    maxLtvPct: 80,
    liqThresholdPct: 85,
    borrowFactorPct: 100,
    maxLongLeverage: jupLendMaxLongLeverage(80), // 4.0x+
    maxShortLeverage: 0,
    canLong: true,
    canShort: false,
    supplyApy: 0.0363,
    usdcBorrowApy: 0.0556,
    availUsdcUsd: 68_000_000,
  });
  const saveSol = makePool({
    venue: "save",
    poolId: "save:sol",
    maxLtvPct: 65,
    liqThresholdPct: 75,
    borrowFactorPct: 100,
    maxLongLeverage: saveMaxLeverage(65, "long", 100),
    maxShortLeverage: saveMaxLeverage(70, "short", 100), // 1.8x
    canLong: true,
    canShort: true,
    borrowApy: 0.0402,
    usdcSupplyApy: 0.0448,
    availBorrowUsd: 6_450_000,
    availUsdcUsd: 3_050_000,
  });

  // 3.8x SOL Long: Kamino (max 3.1x) excluded -> Jupiter Lend wins
  const long4x = rankLendPools([kaminoSol, jupSol, saveSol], "long", 3.8, 1000);
  assert.equal(long4x.length, 1);
  assert.equal(long4x[0].venue, "juplend");

  // 2.0x SOL Long: Jupiter Lend has higher supplyApy + lower usdcBorrowApy -> Jupiter Lend ranks #1, Kamino #2
  const long2x = rankLendPools([kaminoSol, jupSol, saveSol], "long", 2.0, 1000);
  assert.equal(long2x[0].venue, "juplend");
  assert.equal(long2x[1].venue, "kamino");

  // 1.6x SOL Short: Kamino (max 1.4x) excluded -> Save wins (1.8x max)
  const short16x = rankLendPools([kaminoSol, jupSol, saveSol], "short", 1.6, 1000);
  assert.equal(short16x.length, 1);
  assert.equal(short16x[0].venue, "save");

  // 1.3x SOL Short: Save has cheaper borrowApy (4.02% vs 4.72%) & higher usdcSupplyApy (4.48% vs 4.10%) -> Save #1, Kamino #2
  const short13x = rankLendPools([kaminoSol, jupSol, saveSol], "short", 1.3, 1000);
  assert.equal(short13x[0].venue, "save");
  assert.equal(short13x[1].venue, "kamino");
  assert.ok(netCarryApyFor(saveSol, "short", 1.3) > netCarryApyFor(kaminoSol, "short", 1.3));
});

test("mergeMultiPoolMarkets merges Kamino + Jupiter Lend + Save into one seamless CEX market per mint", () => {
  const kaminoBtc = makePool({
    venue: "kamino",
    symbol: "cbBTC",
    perpSymbol: "BTC",
    mint: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
    maxLongLeverage: 3.6,
    maxShortLeverage: 1.7,
    borrowApy: 0.002,
    suppliedUsd: 45_000_000,
    availBorrowUsd: 44_000_000,
  });
  const jupBtc = makePool({
    venue: "juplend",
    vaultId: 11,
    symbol: "cbBTC",
    perpSymbol: "BTC",
    mint: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
    maxLongLeverage: jupLendMaxLongLeverage(85),
    maxShortLeverage: 0,
    canShort: false,
    suppliedUsd: 11_200_000,
    availBorrowUsd: 0,
    availUsdcUsd: 6_730_000,
  });
  const saveBtc = makePool({
    venue: "save",
    symbol: "cbBTC",
    perpSymbol: "BTC",
    mint: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
    maxLongLeverage: 2.4,
    maxShortLeverage: 1.8,
    borrowApy: 0.0463,
    suppliedUsd: 1_880_000,
    availBorrowUsd: 1_670_000,
  });

  const merged = mergeMultiPoolMarkets([kaminoBtc, jupBtc, saveBtc], 2);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].poolCount, 3);
  assert.equal(merged[0].bestLongPool, "juplend");
  assert.ok(merged[0].maxLongLeverage >= 4.9);
  assert.equal(merged[0].maxShortLeverage, 1.8);
  assert.equal(merged[0].feeBps, 2);
  assert.ok(merged[0].availBorrowUsd >= 45_670_000);
});

test("decodeSaveObligation parses 1300-byte mainnet Solend/Save obligation layout", () => {
  const buf = Buffer.alloc(1300);
  const owner = Keypair.generate().publicKey;
  const depRes = Keypair.generate().publicKey;
  const borRes = Keypair.generate().publicKey;
  buf[0] = 1;
  buf.writeBigUInt64LE(474_415_500n, 1);
  Buffer.from(new Uint8Array(32)).copy(buf, 10);
  owner.toBuffer().copy(buf, 42);
  // $1000 deposited (1000 * 10^18)
  const w1000 = 1000n * 1_000_000_000_000_000_000n;
  const w600 = 600n * 1_000_000_000_000_000_000n;
  const writeU128 = (v: bigint, off: number) => {
    let x = v;
    for (let i = 0; i < 16; i++) { buf[off + i] = Number(x & 0xffn); x >>= 8n; }
  };
  writeU128(w1000, 74);
  writeU128(w600, 90);
  buf[202] = 1;
  buf[203] = 1;
  depRes.toBuffer().copy(buf, 204);
  buf.writeBigUInt64LE(1_000_000_000n, 204 + 32);
  writeU128(w1000, 204 + 40);
  const borOff = 204 + 88;
  borRes.toBuffer().copy(buf, borOff);
  writeU128(5_000_000_000n * 1_000_000_000_000_000_000n, borOff + 48);
  writeU128(w600, borOff + 64);

  const d = decodeSaveObligation(buf);
  assert.ok(d);
  assert.equal(d.owner, owner.toBase58());
  assert.equal(Math.round(d.depositedValueUsd), 1000);
  assert.equal(Math.round(d.borrowedValueUsd), 600);
  assert.equal(d.deposits.length, 1);
  assert.equal(d.deposits[0].reserve, depRes.toBase58());
  assert.equal(d.borrows.length, 1);
  assert.equal(d.borrows[0].reserve, borRes.toBase58());
  assert.equal(d.borrows[0].borrowedAmountAtoms, 5_000_000_000n);
  assert.equal(SAVE_MAIN_MARKET.length, 44);
});

test("p0MaxLeverage computes safe 0.xyz cross-margin long & short leverage and ranks in 4-pool router", () => {
  // SOL on 0.xyz: aw=0.80, lw=1.14 against USDC (aw=1.0, lw=1.10)
  const solLong = p0MaxLeverage(0.8, 1.14, "long");
  const solShort = p0MaxLeverage(0.8, 1.14, "short");
  assert.ok(solLong >= 3.2 && solLong <= 3.6, `expected ~3.3x, got ${solLong}`);
  assert.ok(solShort >= 4.2 && solShort <= 5.0, `expected ~4.7x, got ${solShort}`);
  // High-LTV Jupiter Lend vaults unlock 8.8x (90% CF), 10.6x (92% CF), and 13.4x (94% CF WSOL LST Multiply)
  assert.ok(jupLendMaxLongLeverage(90) >= 8.5);
  assert.ok(jupLendMaxLongLeverage(92) >= 10.0);
  assert.ok(jupLendMaxLongLeverage(94) >= 13.0);

  // High liability weight asset (e.g. lw=2.5) is not safely shortable
  assert.equal(p0MaxLeverage(0.5, 2.5, "short"), 0);

  // 4-pool merge includes p0 and elevates short leverage when p0 beats Save/Kamino
  const k = makePool({ venue: "kamino", maxShortLeverage: 1.6, borrowApy: 0.08, availBorrowUsd: 5_000_000 });
  const p0 = makePool({
    venue: "p0",
    poolId: "p0:sol",
    maxLongLeverage: solLong,
    maxShortLeverage: solShort,
    borrowApy: 0.055,
    usdcSupplyApy: 0.054,
    availBorrowUsd: 2_500_000,
    availUsdcUsd: 1_500_000,
  });
  const merged = mergeMultiPoolMarkets([k, p0], 2);
  assert.equal(merged[0].poolCount, 2);
  assert.equal(merged[0].bestShortPool, "p0");
  assert.equal(merged[0].maxShortLeverage, solShort);

  const ranked = rankLendPools([k, p0], "short", 2.5, 500);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].venue, "p0");
});
