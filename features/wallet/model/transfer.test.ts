import test from "node:test";
import assert from "node:assert/strict";
import {
  flipVenuePair,
  floorTransferAmount,
  formatTransferPreset,
  pickEarnSupplyTarget,
  pickEarnWithdrawTarget,
  resolveTransferPlan,
  selectVenuePair,
  transferProblem,
} from "./transfer.ts";
import type { EarnAccountSnapshot, LendBook } from "../../earn/model/lend.ts";
import { SOL_MINT } from "./send.ts";
import { USDC } from "./pnl.ts";

const SAMPLE_BOOK: LendBook = {
  reserves: [
    {
      kind: "reserve",
      id: "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59",
      market: "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF",
      symbol: "USDC",
      mint: USDC,
      supplyApy: 0.064,
      borrowApy: 0.082,
      maxLtv: 0.8,
      suppliedUsd: 120_000_000,
      borrowedUsd: 90_000_000,
    },
    {
      kind: "reserve",
      id: "d4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q",
      market: "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF",
      symbol: "SOL",
      mint: SOL_MINT,
      supplyApy: 0.058,
      borrowApy: 0.071,
      maxLtv: 0.75,
      suppliedUsd: 85_000_000,
      borrowedUsd: 40_000_000,
    },
  ],
  vaults: [],
  jup: [
    {
      kind: "jup",
      id: "9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D",
      symbol: "USDC",
      mint: USDC,
      decimals: 6,
      apy: 0.078,
      supplyApy: 0.068,
      rewardsApy: 0.01,
      tvlUsd: 45_000_000,
      price: 1,
      shareMint: "9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D",
      assetsPerShare: 1.02,
    },
  ],
  jvaults: [],
  stake: [],
  hylo: [],
  at: 1_700_000_000_000,
};

const SAMPLE_EARN_ACCT: EarnAccountSnapshot = {
  owner: "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF",
  positions: [
    {
      kind: "jup",
      id: "9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D",
      symbol: "USDC",
      side: "supplied",
      amount: 425.678,
      usd: 425.68,
      apy: 0.078,
    },
  ],
  suppliedUsd: 425.68,
  borrowedUsd: 0,
  positionsComplete: true,
  unavailable: [],
  ltv: 0,
  liquidationLtv: null,
};

test("selectVenuePair and flipVenuePair never collapse From and To into the same venue", () => {
  assert.deepEqual(selectVenuePair("wallet", "margin", "from", "margin"), { from: "margin", to: "wallet" });
  assert.deepEqual(selectVenuePair("wallet", "margin", "to", "wallet"), { from: "margin", to: "wallet" });
  assert.deepEqual(selectVenuePair("wallet", "margin", "to", "earn"), { from: "wallet", to: "earn" });
  assert.deepEqual(flipVenuePair("wallet", "earn"), { from: "earn", to: "wallet" });
});

test("pickEarnSupplyTarget selects highest-APY liquid pool per asset", () => {
  const usdcPool = pickEarnSupplyTarget(SAMPLE_BOOK, "USDC");
  assert.equal(usdcPool?.protocol, "Jupiter Earn");
  assert.equal(usdcPool?.apy, 0.078);

  const solPool = pickEarnSupplyTarget(SAMPLE_BOOK, "SOL");
  assert.equal(solPool?.protocol, "Kamino");
  assert.equal(solPool?.apy, 0.058);
});

test("pickEarnWithdrawTarget finds active instant-withdraw position and ignores borrowed legs", () => {
  const target = pickEarnWithdrawTarget(SAMPLE_EARN_ACCT, SAMPLE_BOOK, "USDC");
  assert.equal(target?.protocol, "Jupiter Earn");
  assert.equal(target?.amount, 425.678);
  assert.equal(pickEarnWithdrawTarget(SAMPLE_EARN_ACCT, SAMPLE_BOOK, "SOL"), null);
});

test("resolveTransferPlan computes 1-step and 2-step routes and reserves SOL gas", () => {
  const balances = {
    walletUsdc: 1250.456,
    walletSol: 2.50209,
    marginFreeUsdc: 310.89,
    marginPostedSol: 1.25,
    solPriceUsd: 190,
  };

  const wToM = resolveTransferPlan({ from: "wallet", to: "margin", asset: "SOL", balances, book: SAMPLE_BOOK });
  assert.equal(wToM.mode, "margin-deposit");
  assert.equal(wToM.steps, 1);
  assert.equal(wToM.maxAmount, 2.5);

  const wToE = resolveTransferPlan({ from: "wallet", to: "earn", asset: "USDC", balances, book: SAMPLE_BOOK });
  assert.equal(wToE.mode, "earn-supply");
  assert.equal(wToE.maxAmount, 1250.45);
  assert.equal(wToE.targetApy, 0.078);

  const mToE = resolveTransferPlan({
    from: "margin",
    to: "earn",
    asset: "USDC",
    balances,
    book: SAMPLE_BOOK,
    earnAccount: SAMPLE_EARN_ACCT,
  });
  assert.equal(mToE.mode, "margin-to-earn");
  assert.equal(mToE.steps, 2);
  assert.equal(mToE.maxAmount, 310.89);

  const eToM = resolveTransferPlan({
    from: "earn",
    to: "margin",
    asset: "USDC",
    balances,
    book: SAMPLE_BOOK,
    earnAccount: SAMPLE_EARN_ACCT,
  });
  assert.equal(eToM.mode, "earn-to-margin");
  assert.equal(eToM.steps, 2);
  assert.equal(eToM.maxAmount, 425.67);
});

test("presets and validation guard gas and balance boundaries cleanly", () => {
  assert.equal(floorTransferAmount(19.999, "USDC"), 19.99);
  assert.equal(formatTransferPreset(100, 25, "USDC"), "25");
  assert.equal(formatTransferPreset(1.23456, 50, "SOL"), "0.6172");

  const plan = resolveTransferPlan({
    from: "wallet",
    to: "margin",
    asset: "USDC",
    balances: { walletUsdc: 50, walletSol: 0.05, marginFreeUsdc: 0, marginPostedSol: 0, solPriceUsd: 180 },
    book: SAMPLE_BOOK,
  });
  assert.equal(transferProblem(25, plan, 0.05), null);
  assert.equal(transferProblem(60, plan, 0.05), "Exceeds available USDC (50)");
  assert.equal(transferProblem(10, plan, 0.0001), "Add a small amount of SOL for network fees");
});
