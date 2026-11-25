import test from "node:test";
import assert from "node:assert/strict";
process.env.RELAY_NO_LISTEN = "1";
process.env.DATA_API_URL = process.env.DATA_API_URL || "https://perp-api.phoenix.trade";
const { exitProblem, units, reasonOf } = await import("./server.mjs");

test("take-profit and stop-loss must sit on the right side of the entry", () => {
  assert.equal(exitProblem(true, 100, 110, 90), null);
  assert.match(exitProblem(true, 100, 95, 0), /above/);
  assert.match(exitProblem(true, 100, 0, 105), /below/);
  assert.equal(exitProblem(false, 100, 90, 110), null);
  assert.match(exitProblem(false, 100, 105, 0), /below/);
  assert.match(exitProblem(false, 100, 0, 95), /above/);
  assert.equal(exitProblem(true, 0, 95, 105), null, "no reference price: nothing to check");
});

test("quantities are plain decimals the SDK accepts", () => {
  assert.equal(units(1e-7), "0.0000001");
  assert.equal(units(1234.5), "1234.5");
  assert.equal(units(0.5), "0.5");
});

test("program logs turn into a sentence a trader can act on", () => {
  assert.match(reasonOf({}, ["Program log: EmberError: 6028 - Insufficient balance. Expected: 10000000, Actual: 0"]), /USDC in your wallet/);
  assert.match(reasonOf({}, ["Program log: Reduce-only order size is greater than trader position"]), /Reduce-only/);
  assert.match(reasonOf({}, ["Program log: Position not found: trader does not have a position in the asset"]), /no open position/);
  assert.match(reasonOf({}, ["Program log: Order size must be non-zero"]), /minimum/);
  assert.match(reasonOf({}, ["Program log: Something new happened"]), /Something new happened/);
});

test("a SOL deposit is refused past Phoenix's caps or the wallet's balance, never clamped after signing", async () => {
  const { solDepositPlan } = await import("./server.mjs");
  const S = 1_000_000_000n;
  const base = { walletLamports: 10n * S, perTraderMax: 1000n * S, mine: 0n, globalMax: 50_000n * S, globalNow: 6_819n * S };
  assert.equal(solDepositPlan({ ...base, lamports: 2n * S }).ok, true);
  assert.match(solDepositPlan({ ...base, lamports: 10n * S }).message, /0\.01 SOL/);           // nothing left for fees
  assert.match(solDepositPlan({ ...base, lamports: 2n * S, mine: 999n * S }).message, /at most 1\.0000 SOL/);
  assert.match(solDepositPlan({ ...base, lamports: 2n * S, globalNow: 50_000n * S }).message, /cap is full/);
  assert.match(solDepositPlan({ ...base, lamports: 0n }).message, /Enter an amount/);
});


test("Ember deposits and withdrawals use wallet USDC with RPC-derived exchange metadata", async () => {
  const venue = await import("@ellipsis-labs/rise");
  const { ixClient } = await import("./server.mjs");
  const authority = "11111111111111111111111111111111";
  const receipt = "So11111111111111111111111111111111111111112";
  const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const exchange = { usdcMint: receipt, canonicalMint: receipt, globalTraderIndex: [authority],
    activeTraderBuffer: [authority], perpAssetMap: authority, withdrawQueue: authority };
  const client = ixClient({ ready: async () => ({ exchange }) });
  const params = { authority, amount: 1_000_000n };
  const deposit = await venue.buildDepositFlow(params, client);
  const withdrawal = await venue.buildWithdrawFlow(params, client);
  for (const ix of [deposit.named.emberDeposit, withdrawal.named.emberWithdraw]) {
    assert.equal(ix.accounts[2].address, usdc);
    assert.equal(ix.accounts[3].address, receipt);
    assert.equal(ix.accounts[4].address, await venue.getPhoenixTraderTokenAccountAddress(authority, usdc));
  }
});
