import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import {
  GMX_SOLANA_PROGRAMS,
  JUPITER_PERPS_PROGRAMS,
  PHOENIX_PROGRAMS,
  auditVirtualAmmBundle,
  buildUnifiedDepthLadder,
  evalVenueCost,
  solveVirtualAmm,
  walkPhoenixBook,
  type GmxDepthInput,
  type JupiterDepthInput,
  type PhoenixDepthInput,
} from "./virtual-amm.ts";

const PHX_SAMPLE: PhoenixDepthInput = {
  venue: "phoenix",
  marketId: "SOL",
  mark: 100,
  maxLeverage: 25,
  minCollateralUsd: 1,
  takerFeeBps: 5,
  platformFeeBps: 2,
  fundingYear: 0.1,
  asks: [
    [100.02, 50],   // $5,001
    [100.15, 100],  // $10,015
    [100.50, 200],  // $20,100
    [101.20, 250],  // $25,300
  ],
  bids: [
    [99.98, 50],
    [99.85, 100],
    [99.50, 200],
    [98.80, 250],
  ],
  fixedGasUsd: 0.002,
};

const JUP_SAMPLE: JupiterDepthInput = {
  venue: "jupiter",
  marketId: "So11111111111111111111111111111111111111112",
  mark: 100,
  maxLeverage: 100,
  minCollateralUsd: 10,
  openFeeBps: 6,
  platformFeeBps: 2,
  maxPriceImpactBps: 94,
  longAvailableUsd: 400_000,
  shortAvailableUsd: 400_000,
  longUtilizationPct: 20,
  shortUtilizationPct: 35,
  borrowYearLong: 0.12,
  borrowYearShort: 0.08,
  fixedGasUsd: 0.004,
};

const GMX_SKEWED_SHORT: GmxDepthInput = {
  venue: "gmx",
  marketId: "GmxSolPool111111111111111111111111111111111",
  mark: 100,
  maxLeverage: 50,
  minCollateralUsd: 2,
  platformFeeBps: 2,
  longAvailableUsd: 250_000,
  shortAvailableUsd: 250_000,
  oiLongUsd: 50_000,
  oiShortUsd: 200_000, // Heavy short skew -> Long balances OI & earns positive price impact rebate!
  poolLongUsd: 300_000,
  poolShortUsd: 300_000,
  fundingYearLong: -0.05,
  fundingYearShort: 0.15,
  borrowYearLong: 0.02,
  borrowYearShort: 0.09,
  fixedGasUsd: 0.025,
};

test("walkPhoenixBook enforces hard depth cap without extrapolating beyond resting levels", () => {
  const small = walkPhoenixBook(PHX_SAMPLE.asks, "long", 5_000, 100);
  assert.ok(small.filledUsd >= 4999.9);
  assert.ok(Math.abs((small.avgPrice ?? 0) - 100.02) < 1e-6);

  const huge = walkPhoenixBook(PHX_SAMPLE.asks, "long", 200_000, 100);
  assert.ok(huge.filledUsd < 70_000, "must never invent phantom depth past resting book");
  const evalHuge = evalVenueCost(PHX_SAMPLE, "long", 200_000, 100, 4);
  assert.equal(evalHuge.fillable, false);
});

test("GMX balancing order receives positive price impact rebate (negative impactBps)", () => {
  const longCost = evalVenueCost(GMX_SKEWED_SHORT, "long", 30_000, 100, 4);
  const shortCost = evalVenueCost(GMX_SKEWED_SHORT, "short", 30_000, 100, 4);
  assert.equal(longCost.fillable, true);
  assert.equal(longCost.hasRebate, true, "long balances short-heavy GMX OI skew");
  assert.ok(longCost.impactBps < 0, `expected negative impactBps rebate, got ${longCost.impactBps}`);
  assert.ok(shortCost.impactBps > 0, `expected positive impactBps penalty for worsening skew, got ${shortCost.impactBps}`);
  assert.ok(longCost.totalCostUsd < shortCost.totalCostUsd);
});

test("Anti-split guard keeps small orders single-venue while splitting large orders for genuine price improvement", () => {
  const small = solveVirtualAmm({
    symbol: "SOL", side: "long", sizeUsd: 500, leverage: 10, holdHours: 4,
    venues: [PHX_SAMPLE, JUP_SAMPLE, GMX_SKEWED_SHORT],
  });
  assert.equal(small.ok, true);
  assert.equal(small.isSplit, false, "small $500 order must stay single-leg via anti-split guard");
  assert.equal(small.legs.length, 1);

  // Large $200,000 order with balanced GMX pool + tight Jupiter pool + Phoenix L2 book -> splitting beats every single venue!
  const balancedGmx: GmxDepthInput = { ...GMX_SKEWED_SHORT, oiLongUsd: 150_000, oiShortUsd: 150_000, poolLongUsd: 220_000, poolShortUsd: 220_000, longAvailableUsd: 260_000 };
  const midJup: JupiterDepthInput = { ...JUP_SAMPLE, longAvailableUsd: 260_000, longUtilizationPct: 50 };
  const large = solveVirtualAmm({
    symbol: "SOL", side: "long", sizeUsd: 200_000, leverage: 10, holdHours: 4,
    venues: [PHX_SAMPLE, midJup, balancedGmx],
  });
  assert.equal(large.ok, true);
  assert.equal(large.isSplit, true);
  assert.ok(large.legs.length >= 2);
  assert.equal(large.executionMode, "atomic-bundle");
  const sumUsd = large.legs.reduce((s, l) => s + l.sizeUsd, 0);
  assert.ok(Math.abs(sumUsd - 200_000) < 1e-3);
  assert.ok(large.savingsVsBestSingleUsd >= 1.5, `expected savings >= $1.50, got ${large.savingsVsBestSingleUsd}`);
  assert.ok(large.savingsVsBestSingleBps >= 3.0, `expected savings >= 3 bps, got ${large.savingsVsBestSingleBps}`);
});

test("Forced split succeeds when order size exceeds every individual venue liquidity cap", () => {
  const tightJup: JupiterDepthInput = { ...JUP_SAMPLE, longAvailableUsd: 80_000 };
  const tightGmx: GmxDepthInput = { ...GMX_SKEWED_SHORT, longAvailableUsd: 80_000 };
  // Max single venue is ~73.6k, combined is ~207k -> $140k MUST force split
  const res = solveVirtualAmm({
    symbol: "SOL", side: "long", sizeUsd: 140_000, leverage: 5, holdHours: 4,
    venues: [PHX_SAMPLE, tightJup, tightGmx],
  });
  assert.equal(res.ok, true);
  assert.equal(res.isSplit, true);
  assert.equal(res.forcedSplit, true);
  assert.equal(res.legs.length, 3);
});

test("Unified depth ladder combines all 3 venues monotonically", () => {
  const ladder = buildUnifiedDepthLadder([PHX_SAMPLE, JUP_SAMPLE, GMX_SKEWED_SHORT]);
  assert.equal(ladder.mid, 100);
  assert.equal(ladder.asks.length, 8);
  assert.equal(ladder.bids.length, 8);
  for (let i = 1; i < ladder.asks.length; i++) {
    assert.ok(ladder.asks[i].cumulativeSize >= ladder.asks[i - 1].cumulativeSize);
    assert.ok(ladder.asks[i].price > ladder.asks[i - 1].price);
    assert.ok(ladder.bids[i].price < ladder.bids[i - 1].price);
  }
  assert.ok(ladder.asks[ladder.asks.length - 1].cumulativeSize > 5000);
});

function makeV0LegTx(payer: PublicKey, blockhash: string, programId: string, solTransferLamports = 0): string {
  const ixs: TransactionInstruction[] = [
    new TransactionInstruction({
      programId: new PublicKey(programId),
      keys: [{ pubkey: payer, isSigner: true, isWritable: true }],
      data: Buffer.from([1, 2, 3, 4]),
    }),
  ];
  if (solTransferLamports > 0) {
    ixs.push(SystemProgram.transfer({
      fromPubkey: payer,
      toPubkey: Keypair.generate().publicKey,
      lamports: solTransferLamports,
    }));
  }
  const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(msg).serialize()).toString("base64");
}

test("8-point auditVirtualAmmBundle passes valid 3-leg bundle and catches every single attack vector", () => {
  const wallet = Keypair.generate().publicKey;
  const bh1 = "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N";
  const bh2 = "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM";

  const phxTx = makeV0LegTx(wallet, bh1, PHOENIX_PROGRAMS[0], 5_000);
  const jupTx = makeV0LegTx(wallet, bh1, JUPITER_PERPS_PROGRAMS[0], 5_000);
  const gmxTx = makeV0LegTx(wallet, bh1, GMX_SOLANA_PROGRAMS[0], 305_000);

  const valid = auditVirtualAmmBundle({
    wallet: wallet.toBase58(),
    side: "long",
    opening: true,
    requestedSizeUsd: 30_000,
    slippageBps: 50,
    jitoTipLamports: 100_000,
    legs: [
      { venue: "phoenix", txBase64: phxTx, sizeUsd: 10_000, entryPrice: 100, worstPrice: 100.5, submit: "send", simulatedOk: true },
      { venue: "jupiter", txBase64: jupTx, sizeUsd: 10_000, entryPrice: 100, worstPrice: 100.6, submit: "send", simulatedOk: true },
      { venue: "gmx", txBase64: gmxTx, sizeUsd: 10_000, entryPrice: 100, worstPrice: 100.6, submit: "send", simulatedOk: true },
    ],
  });
  assert.equal(valid.ok, true, `Expected valid audit, got: ${valid.reasons.join(" | ")}`);
  assert.equal(valid.checks.length, 8);

  // Attack 1: Rogue unknown program
  const rogue = auditVirtualAmmBundle({
    wallet: wallet.toBase58(), side: "long", opening: true, requestedSizeUsd: 10_000, slippageBps: 50,
    legs: [{ venue: "gmx", txBase64: makeV0LegTx(wallet, bh1, Keypair.generate().publicKey.toBase58()), sizeUsd: 10_000, entryPrice: 100, worstPrice: 100.5, submit: "send", simulatedOk: true }],
  });
  assert.equal(rogue.ok, false);
  assert.ok(rogue.reasons.some((r) => r.startsWith("program_whitelist:")));

  // Attack 2: Rogue feePayer hijack
  const wrongPayer = auditVirtualAmmBundle({
    wallet: wallet.toBase58(), side: "long", opening: true, requestedSizeUsd: 10_000, slippageBps: 50,
    legs: [{ venue: "gmx", txBase64: makeV0LegTx(Keypair.generate().publicKey, bh1, GMX_SOLANA_PROGRAMS[0]), sizeUsd: 10_000, entryPrice: 100, worstPrice: 100.5, submit: "send", simulatedOk: true }],
  });
  assert.equal(wrongPayer.ok, false);
  assert.ok(wrongPayer.reasons.some((r) => r.startsWith("payer_signer_isolation:")));

  // Attack 3: Excessive SOL drain (2 SOL hidden transfer!)
  const drain = auditVirtualAmmBundle({
    wallet: wallet.toBase58(), side: "long", opening: true, requestedSizeUsd: 1_000, slippageBps: 50,
    legs: [{ venue: "jupiter", txBase64: makeV0LegTx(wallet, bh1, JUPITER_PERPS_PROGRAMS[0], 2_000_000_000), sizeUsd: 1_000, entryPrice: 100, worstPrice: 100.5, submit: "send", simulatedOk: true }],
  });
  assert.equal(drain.ok, false);
  assert.ok(drain.reasons.some((r) => r.startsWith("sol_drain_bound:")));

  // Attack 4: Notional mismatch (silent double-sizing!)
  const doubleSized = auditVirtualAmmBundle({
    wallet: wallet.toBase58(), side: "long", opening: true, requestedSizeUsd: 10_000, slippageBps: 50,
    legs: [{ venue: "phoenix", txBase64: phxTx, sizeUsd: 20_000, entryPrice: 100, worstPrice: 100.5, submit: "send", simulatedOk: true }],
  });
  assert.equal(doubleSized.ok, false);
  assert.ok(doubleSized.reasons.some((r) => r.startsWith("notional_conservation:")));

  // Attack 5: Mismatched blockhash across bundle legs
  const badHash = auditVirtualAmmBundle({
    wallet: wallet.toBase58(), side: "long", opening: true, requestedSizeUsd: 20_000, slippageBps: 50,
    legs: [
      { venue: "phoenix", txBase64: phxTx, sizeUsd: 10_000, entryPrice: 100, worstPrice: 100.5, submit: "send", simulatedOk: true },
      { venue: "gmx", txBase64: makeV0LegTx(wallet, bh2, GMX_SOLANA_PROGRAMS[0]), sizeUsd: 10_000, entryPrice: 100, worstPrice: 100.5, submit: "send", simulatedOk: true },
    ],
  });
  assert.equal(badHash.ok, false);
  assert.ok(badHash.reasons.some((r) => r.startsWith("shared_blockhash:")));

  // Attack 6: Excessive Jito tip
  const badTip = auditVirtualAmmBundle({
    wallet: wallet.toBase58(), side: "long", opening: true, requestedSizeUsd: 10_000, slippageBps: 50, jitoTipLamports: 10_000_000,
    legs: [{ venue: "phoenix", txBase64: phxTx, sizeUsd: 10_000, entryPrice: 100, worstPrice: 100.5, submit: "send", simulatedOk: true }],
  });
  assert.equal(badTip.ok, false);
  assert.ok(badTip.reasons.some((r) => r.startsWith("size_and_bundle_bounds:")));

  // Attack 7: Slippage limit violation (500 bps worst price when user requested 50 bps!)
  const badSlip = auditVirtualAmmBundle({
    wallet: wallet.toBase58(), side: "long", opening: true, requestedSizeUsd: 10_000, slippageBps: 50,
    legs: [{ venue: "phoenix", txBase64: phxTx, sizeUsd: 10_000, entryPrice: 100, worstPrice: 105.0, submit: "send", simulatedOk: true }],
  });
  assert.equal(badSlip.ok, false);
  assert.ok(badSlip.reasons.some((r) => r.startsWith("slippage_bound:")));

  // Attack 8: Unsimulated leg
  const unsim = auditVirtualAmmBundle({
    wallet: wallet.toBase58(), side: "long", opening: true, requestedSizeUsd: 10_000, slippageBps: 50,
    legs: [{ venue: "phoenix", txBase64: phxTx, sizeUsd: 10_000, entryPrice: 100, worstPrice: 100.5, submit: "send", simulatedOk: false }],
  });
  assert.equal(unsim.ok, false);
  assert.ok(unsim.reasons.some((r) => r.startsWith("simulation_verified:")));

  // Also verify legacy Transaction serialization passes audit cleanly
  const legacyTx = new Transaction({ feePayer: wallet, recentBlockhash: bh1 }).add(
    new TransactionInstruction({
      programId: new PublicKey(PHOENIX_PROGRAMS[0]),
      keys: [{ pubkey: wallet, isSigner: true, isWritable: true }],
      data: Buffer.from([7, 8, 9]),
    }),
  );
  const legacyOk = auditVirtualAmmBundle({
    wallet: wallet.toBase58(), side: "short", opening: true, requestedSizeUsd: 5_000, slippageBps: 50,
    legs: [{ venue: "phoenix", txBase64: legacyTx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), sizeUsd: 5_000, entryPrice: 100, worstPrice: 99.5, submit: "send", simulatedOk: true }],
  });
  assert.equal(legacyOk.ok, true);
});

test("Unrestricted micro-order & Limit order aggregator routes sub-lot BTC ($1.50) to GMX and >=1-lot SOL ($0.80) to Phoenix", () => {
  const phxBtc: PhoenixDepthInput = {
    ...PHX_SAMPLE,
    marketId: "BTC",
    mark: 60_000,
    minCollateralUsd: 0.30, // 0.0001 BTC * 60000 / 20x
    minNotionalUsd: 6.0,    // 1 Phoenix lot = 0.0001 BTC = $6.00
    makerFeeBps: 0.5,
    asks: [[60_005, 1.5], [60_050, 3]],
    bids: [[59_995, 1.5], [59_950, 3]],
  };
  const gmxBtc: GmxDepthInput = {
    ...GMX_SKEWED_SHORT,
    marketId: "GmxBtcPool111111111111111111111111111111111",
    mark: 60_000,
    minCollateralUsd: 0.10, // Verified on-chain GMX micro floor
    minNotionalUsd: 0.10,
  };
  const jupBtc: JupiterDepthInput = {
    ...JUP_SAMPLE,
    marketId: "JupBtcMint111111111111111111111111111111111",
    mark: 60_000,
    minCollateralUsd: 10,
  };

  // 1. Sub-lot $1.50 BTC Market order ($0.50 margin at 3x < $6.00 Phoenix 1-lot) -> routes 100% to GMX!
  const microBtcMkt = solveVirtualAmm({
    symbol: "BTC",
    side: "long",
    sizeUsd: 1.5,
    leverage: 3,
    venues: [phxBtc, jupBtc, gmxBtc],
  });
  assert.equal(microBtcMkt.ok, true);
  assert.equal(microBtcMkt.legs.length, 1);
  assert.equal(microBtcMkt.legs[0].venue, "gmx");

  // 2. Sub-lot $1.50 BTC Resting Limit order at $58,500 -> routes 100% to GMX LimitIncrease!
  const microBtcLim = solveVirtualAmm({
    symbol: "BTC",
    side: "long",
    orderType: "limit",
    limitPrice: 58_500,
    sizeUsd: 1.5,
    leverage: 3,
    venues: [phxBtc, jupBtc, gmxBtc],
  });
  assert.equal(microBtcLim.ok, true);
  assert.equal(microBtcLim.isRestingLimit, true);
  assert.equal(microBtcLim.legs.length, 1);
  assert.equal(microBtcLim.legs[0].venue, "gmx");
  assert.equal(microBtcLim.blendedEntry, 58_500);

  // 3. >=1-lot ($12 BTC Resting Limit at $58,500) -> routes to Phoenix CLOB for 0.5 bps maker fee + L2 book!
  const clobBtcLim = solveVirtualAmm({
    symbol: "BTC",
    side: "long",
    orderType: "limit",
    limitPrice: 58_500,
    sizeUsd: 12,
    leverage: 3,
    venues: [phxBtc, jupBtc, gmxBtc],
  });
  assert.equal(clobBtcLim.ok, true);
  assert.equal(clobBtcLim.isRestingLimit, true);
  assert.equal(clobBtcLim.legs[0].venue, "phoenix");

  // 4. Micro $0.80 SOL order ($0.40 margin at 2x >= 0.01 SOL = $0.71 lot) -> routes to Phoenix sync CLOB!
  const phxSolMicro: PhoenixDepthInput = {
    ...PHX_SAMPLE,
    mark: 71,
    minCollateralUsd: 0.03,
    minNotionalUsd: 0.71,
    asks: [[71.01, 50]],
    bids: [[70.99, 50]],
  };
  const gmxSolMicro: GmxDepthInput = { ...GMX_SKEWED_SHORT, mark: 71, minCollateralUsd: 0.10 };
  const microSol = solveVirtualAmm({
    symbol: "SOL",
    side: "long",
    sizeUsd: 0.80,
    leverage: 2,
    venues: [phxSolMicro, gmxSolMicro],
  });
  assert.equal(microSol.ok, true);
  assert.equal(microSol.legs[0].venue, "phoenix");

  // 5. Marketable Limit order caps Phoenix book walk strictly at `limitPrice`
  const cappedWalk = walkPhoenixBook(PHX_SAMPLE.asks, "long", 20_000, 100, 100.10);
  // Only level 0 ($100.02 * 50 = $5,001) is <= $100.10; levels at $100.15+ are excluded!
  assert.ok(Math.abs(cappedWalk.maxAvailableUsd - 5001) < 1e-6);
});
