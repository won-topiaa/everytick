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
  assert.match(reasonOf({}, ["Transfer: insufficient lamports 979556, need 2072640"]), /little SOL/);
  assert.match(reasonOf({}, ["Transfer: insufficient lamports 979556, need 2072640"]), /0\.0010 SOL in wallet, needs 0\.0021 SOL/);
  assert.match(reasonOf({}, ["Program log: Something new happened"]), /Something new happened/);
});

test("sessionFundingLamports sizes one-click fee funding to wallet SOL and falls back cleanly when SOL is in Phoenix", async () => {
  const { sessionFundingLamports } = await import("./server.mjs");
  assert.deepEqual(sessionFundingLamports(0, 500_000), { ok: true, lamports: 0 });
  assert.deepEqual(sessionFundingLamports(5_000_000, 11_000_000), { ok: true, lamports: 5_000_000 });
  assert.deepEqual(sessionFundingLamports(5_000_000, 4_000_000), { ok: true, lamports: 2_500_000 });
  const low = sessionFundingLamports(5_000_000, 1_004_556);
  assert.equal(low.ok, false);
  assert.equal(low.code, "low-sol-session");
  assert.match(low.message, /0\.0010 SOL/);
  assert.match(low.message, /wallet approval/);
});

test("parseSourceIps keeps valid unique IPv4 addresses only", async () => {
  const { parseSourceIps } = await import("./server.mjs");
  assert.deepEqual(parseSourceIps("172.31.23.223, 172.31.26.217, bad, 172.31.23.223, 172.31.30.24"), ["172.31.23.223", "172.31.26.217", "172.31.30.24"]);
  assert.deepEqual(parseSourceIps(""), []);
});

test("isolatedLiquidation matches Phoenix maintenance fraction locally", async () => {
  const { isolatedLiquidation } = await import("./server.mjs");
  const sol = { leverageTiers: [{ maxLeverage: 25 }], riskFactors: { maintenanceBps: 5000 } }; // mm = 0.02
  const longLiq = isolatedLiquidation(true, 100, 1, 10, sol);
  assert.ok(longLiq !== null && Math.abs(longLiq - (90 / 0.98)) < 1e-6);
  const shortLiq = isolatedLiquidation(false, 100, 1, 10, sol);
  assert.ok(shortLiq !== null && Math.abs(shortLiq - (110 / 1.02)) < 1e-6);
  assert.equal(isolatedLiquidation(true, 0, 1, 10, sol), null);
});

test("pickIsolatedSlot prefers existing asset slot, then empty slot, then unregistered (skipping maker)", async () => {
  const { pickIsolatedSlot } = await import("./server.mjs");
  const auth = "11111111111111111111111111111111";
  const rows = [
    { sub: 1, exists: true, maxPositions: 1, assetIds: [5], positionAuthority: auth },
    { sub: 2, exists: true, maxPositions: 1, assetIds: [], positionAuthority: auth },
    { sub: 3, exists: true, maxPositions: 1, assetIds: [0], positionAuthority: auth },
    { sub: 4, exists: false, maxPositions: 0, assetIds: [], positionAuthority: "" },
  ];
  assert.deepEqual(pickIsolatedSlot(rows, 0, auth, 97), { sub: 3, needsRegistration: false, existing: true });
  assert.deepEqual(pickIsolatedSlot(rows, 7, auth, 97), { sub: 2, needsRegistration: false, existing: false });
  assert.deepEqual(pickIsolatedSlot([
    { sub: 97, exists: false, maxPositions: 0, assetIds: [], positionAuthority: "" },
    { sub: 98, exists: false, maxPositions: 0, assetIds: [], positionAuthority: "" },
  ], 7, auth, 97), { sub: 98, needsRegistration: true, existing: false });
});

test("isFlightFeeFailure detects Flight builder-fee 0x5004 without masking real margin failures", async () => {
  const { isFlightFeeFailure } = await import("./server.mjs");
  assert.equal(isFlightFeeFailure([
    "Program F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W invoke [1]",
    "Program log: Phoenix Flight: Proxy",
    "Program log: Phoenix Eternal: Place Market Order",
    "Program log: Phoenix Eternal: Transfer Collateral",
    "Program log: MarginInsufficientCollateral: Insufficient withdrawable collateral: requested 13526 quote lots, available 0 quote lots",
    "Program EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih failed: custom program error: 0x5004",
  ]), true);
  assert.equal(isFlightFeeFailure([
    "Program log: Phoenix Eternal: Place Market Order",
    "Program log: InsufficientMargin: initial margin exceeded",
  ]), false);
});

test("a SOL deposit is refused past Phoenix's caps or the wallet's balance, never clamped after signing", async () => {
  const { solDepositPlan } = await import("./server.mjs");
  const S = 1_000_000_000n;
  const base = { walletLamports: 10n * S, perTraderMax: 1000n * S, mine: 0n, globalMax: 50_000n * S, globalNow: 6_819n * S };
  assert.equal(solDepositPlan({ ...base, lamports: 2n * S }).ok, true);
  assert.match(solDepositPlan({ ...base, lamports: 10n * S }).message, /0\.002 SOL/);          // nothing left for fees
  assert.equal(solDepositPlan({ ...base, walletLamports: 8_000_000n, lamports: 5_000_000n }).ok, true); // small SOL wallet allowed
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

test("relay sponsor guard refuses any instruction that references the sponsor pubkey", async () => {
  const { Keypair, SystemProgram } = await import("@solana/web3.js");
  const { isRelaySponsorSafe } = await import("./server.mjs");
  const sponsor = Keypair.generate().publicKey;
  const user = Keypair.generate().publicKey;
  const other = Keypair.generate().publicKey;
  const okIx = SystemProgram.transfer({ fromPubkey: user, toPubkey: other, lamports: 5000 });
  const badIx = SystemProgram.transfer({ fromPubkey: sponsor, toPubkey: user, lamports: 5000 });
  assert.equal(isRelaySponsorSafe([okIx], sponsor), true);
  assert.equal(isRelaySponsorSafe([okIx, badIx], sponsor), false);
  assert.equal(isRelaySponsorSafe([], sponsor), false);
});

test("matchesCollateralAsset resolves SOL and USDC by symbol or canonical mint", async () => {
  const { matchesCollateralAsset } = await import("./server.mjs");
  const solRow = { symbol: "SOL", spot: { isActive: true } };
  const usdcRow = { symbol: "USDC" };
  assert.equal(matchesCollateralAsset(solRow, "SOL"), true);
  assert.equal(matchesCollateralAsset(solRow, "So11111111111111111111111111111111111111112"), true);
  assert.equal(matchesCollateralAsset(usdcRow, "USDC"), true);
  assert.equal(matchesCollateralAsset(usdcRow, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), true);
  assert.equal(matchesCollateralAsset(solRow, "USDC"), false);
});

test("needsAuthorityReclaim reclaims stale delegated cross authority only on wallet-signed subaccount 0 orders", async () => {
  const { needsAuthorityReclaim } = await import("./server.mjs");
  const owner = "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9";
  const staleSession = "9bnz4RShgq1hAnLnZbP8kbgBg1kEmcJBYQq3gQbmnSta";
  assert.equal(needsAuthorityReclaim(0, undefined, staleSession, owner), true);
  assert.equal(needsAuthorityReclaim(0, staleSession, staleSession, owner), false);
  assert.equal(needsAuthorityReclaim(0, undefined, owner, owner), false);
  assert.equal(needsAuthorityReclaim(97, undefined, staleSession, owner), false);
});

test("sideOf maps both lowercase and capitalized Phoenix side names accurately", async () => {
  const venue = await import("@ellipsis-labs/rise");
  const { sideOf } = await import("./server.mjs");
  for (const s of ["short", "Short", "ask", "Ask", "ASK", "sell", "Sell"]) {
    assert.equal(sideOf(s), venue.Side.Ask, `expected Ask for ${s}`);
  }
  for (const b of ["long", "Long", "bid", "Bid", "BID", "buy", "Buy", ""]) {
    assert.equal(sideOf(b), venue.Side.Bid, `expected Bid for ${b}`);
  }
});

test("snapToTick rounds off-tick order prices cleanly without IEEE-754 float tails", async () => {
  const { snapToTick } = await import("./server.mjs");
  assert.equal(snapToTick(145.126, 0.01), 145.13);
  assert.equal(snapToTick(95123.4, 0.5), 95123.5);
  assert.equal(snapToTick(0.00001234, 0.0000001), 0.0000123);
  assert.equal(snapToTick(150, 0), 150);
});

test("isMissingTraderAccount flags uninitialized Margin accounts as code=account without confusing low SOL fees", async () => {
  const { isMissingTraderAccount } = await import("./server.mjs");
  assert.equal(isMissingTraderAccount([], "Open your Phoenix account before funding an order."), true);
  assert.equal(isMissingTraderAccount(["Program log: AnchorError caused by account: trader. Error Code: AccountNotInitialized. Error Number: 3012 (0xbc4)."], ""), true);
  assert.equal(isMissingTraderAccount(["Transfer: insufficient lamports 500000, need 2000000"], ""), false);
});

test("checkRegisterBalance requires ~0.028 SOL refundable rent for new Trader PDA creation", async () => {
  const { checkRegisterBalance, REGISTER_MIN_LAMPORTS } = await import("./server.mjs");
  assert.equal(REGISTER_MIN_LAMPORTS, 28_000_000);
  assert.deepEqual(checkRegisterBalance(83_641_300), { ok: true });
  assert.deepEqual(checkRegisterBalance(Number.POSITIVE_INFINITY), { ok: true });
  const low = checkRegisterBalance(15_000_000);
  assert.equal(low.ok, false);
  assert.equal(low.code, "low-sol-register");
  assert.match(low.message, /0\.029 SOL/);
  assert.match(low.message, /0\.0150 SOL/);
});

test("parseLamportShortfall and reasonOf distinguish refundable TP/SL and subaccount deposits from small network fees", async () => {
  const { parseLamportShortfall, reasonOf } = await import("./server.mjs");
  const tpslLogs = ["Transfer: insufficient lamports 13511149, need 19308480"];
  assert.deepEqual(parseLamportShortfall({}, tpslLogs), { haveLamports: 13511149, needLamports: 19308480 });
  const tpslMsg = reasonOf({}, tpslLogs);
  assert.match(tpslMsg, /First-time TP\/SL setup requires 0\.0193 SOL refundable account deposit/);
  assert.doesNotMatch(tpslMsg, /network fees/);

  const isoLogs = ["Transfer: insufficient lamports 13511149, need 27879040"];
  const isoMsg = reasonOf({}, isoLogs);
  assert.match(isoMsg, /Opening a new Margin subaccount requires 0\.0279 SOL refundable account deposit/);
  assert.doesNotMatch(isoMsg, /network fees/);
});

test("usdTickOfMarket converts Phoenix quote-lot tickSize and baseLotsDecimals to true USD tick", async () => {
  const { usdTickOfMarket, snapToTick } = await import("./server.mjs");
  // HYPE: tickSize=10 quote lots/base lot, baseLotsDecimals=2 -> $0.001 (never $10!)
  const hypeTick = usdTickOfMarket({ tickSize: 10, baseLotsDecimals: 2 });
  assert.equal(hypeTick, 0.001);
  assert.equal(snapToTick(62.852 * 1.005, hypeTick), 63.166);
  // BTC: tickSize=100, baseLotsDecimals=4 -> $1
  assert.equal(usdTickOfMarket({ tickSize: 100, baseLotsDecimals: 4 }), 1);
  // GBPUSD: tickSize=1, baseLotsDecimals=1 -> $0.00001
  assert.equal(usdTickOfMarket({ tickSize: 1, baseLotsDecimals: 1 }), 0.00001);
  // PUMP: tickSize=10, baseLotsDecimals=-2 -> $0.0000001
  assert.equal(usdTickOfMarket({ tickSize: 10, baseLotsDecimals: -2 }), 1e-7);
});

test("computeMarketPriceLimit anchors wide spreads to book touch while respecting Phoenix oracle bands", async () => {
  const venue = await import("@ellipsis-labs/rise");
  const { computeMarketPriceLimit } = await import("./server.mjs");
  const mkt500 = { markPriceParameters: { oracleDivergenceRadius: 500 } };
  // OPEN: mark=1.2479, ask0=1.2605 (+1.01% > 0.5% slip), slip=0.005 -> crosses ask0 cleanly
  const openLong = computeMarketPriceLimit({ market: mkt500, side: venue.Side.Bid, mark: 1.2479, touchPrice: 1.2605, slip: 0.005 });
  assert.ok(openLong > 1.2605 && openLong < 1.2479 * 1.047);
  // TXN: mark=280.91, bid0=279.40 (-0.54%), slip=0.005 -> crosses bid0 cleanly
  const txnShort = computeMarketPriceLimit({ market: mkt500, side: venue.Side.Ask, mark: 280.91, touchPrice: 279.40, slip: 0.005 });
  assert.ok(txnShort < 279.40 && txnShort > 280.91 * 0.953);
  // Tight FX band (100 bps): even 2% user slip stays safely inside 94 bps oracle band
  const fx100 = { markPriceParameters: { oracleDivergenceRadius: 100 } };
  const fxLong = computeMarketPriceLimit({ market: fx100, side: venue.Side.Bid, mark: 1.31, touchPrice: 1.3102, slip: 0.02 });
  assert.ok(fxLong <= 1.31 * 1.0094 + 1e-12);
});

test("clampPostOnlyPrice steps 1 tick inside BBO on narrow crosses without rewriting large price typos", async () => {
  const venue = await import("@ellipsis-labs/rise");
  const { clampPostOnlyPrice } = await import("./server.mjs");
  // Long Post-Only at $100.01 when bestAsk ticked down to $100.00 (tick $0.01) -> clamps to $99.99
  assert.equal(clampPostOnlyPrice({ price: 100.01, side: venue.Side.Bid, bestTouch: 100.0, tick: 0.01 }), 99.99);
  // Short Post-Only at $99.99 when bestBid ticked up to $100.00 (tick $0.01) -> clamps to $100.01
  assert.equal(clampPostOnlyPrice({ price: 99.99, side: venue.Side.Ask, bestTouch: 100.0, tick: 0.01 }), 100.01);
  // Already resting maker price ($99.50 < $100.00 bestAsk) is untouched
  assert.equal(clampPostOnlyPrice({ price: 99.5, side: venue.Side.Bid, bestTouch: 100.0, tick: 0.01 }), 99.5);
  // Large typo ($120 on $100 market, +20% > 0.5%) is NOT rewritten
  assert.equal(clampPostOnlyPrice({ price: 120, side: venue.Side.Bid, bestTouch: 100.0, tick: 0.01 }), 120);
});

test("resolveFastTouchPrice prefers warm cache, accepts in-band client touch in 0ms, and rejects outlier client touch", async () => {
  const { resolveFastTouchPrice } = await import("./server.mjs");
  assert.equal(resolveFastTouchPrice({ cachedTouch: 190.15, clientTouchPrice: 190.2, mark: 190.1 }), 190.15);
  assert.equal(resolveFastTouchPrice({ cachedTouch: null, clientTouchPrice: 190.25, mark: 190.0 }), 190.25);
  assert.equal(resolveFastTouchPrice({ cachedTouch: null, clientTouchPrice: 225.0, mark: 190.0 }), null);
});

test("phoenixRefusal: Phoenix's own words for a refused registration, short, with the status, no transaction bytes", async () => {
  const { phoenixRefusal } = await import("./server.mjs");
  assert.equal(phoenixRefusal(400, { error: "invalid_transaction", message: "Blockhash not found" }), "invalid_transaction: Blockhash not found (HTTP 400)");
  assert.equal(phoenixRefusal(403, { error: { code: "not_allowed", message: "Trader is not on the allowlist" } }), "not_allowed: Trader is not on the allowlist (HTTP 403)");
  assert.equal(phoenixRefusal(502, {}, "<html><body>Bad gateway</body></html>"), "Bad gateway (HTTP 502)");
  assert.equal(phoenixRefusal(500, {}, ""), "no reason given (HTTP 500)");
  const tx = "A".repeat(400);
  assert.equal(phoenixRefusal(400, { message: "Simulation failed for " + tx }), "Simulation failed for … (HTTP 400)");
  assert.ok(phoenixRefusal(400, { message: "x ".repeat(300) }).length <= 200 + " (HTTP 400)".length);
});

test("isTransientRegisterError retries cross-region BlockhashNotFound, rate limits, and RPC lag without retrying deterministic instruction errors", async () => {
  const { isTransientRegisterError } = await import("./server.mjs");
  assert.equal(isTransientRegisterError(400, "transaction_simulation_failed", "UiTransactionError(BlockhashNotFound)"), true);
  assert.equal(isTransientRegisterError(429, "rate_limited", ""), true);
  assert.equal(isTransientRegisterError(503, "", "upstream unavailable"), true);
  assert.equal(isTransientRegisterError(400, "unexpected_register_transaction_instruction", ""), false);
  assert.equal(isTransientRegisterError(400, "transaction_simulation_failed", "UiTransactionError(AccountNotFound)"), false);
});

test("sponsoredRegisterSafe: our sponsor pays only for Phoenix's own registration, as its payer and nowhere else", async () => {
  const { sponsoredRegisterSafe } = await import("./server.mjs");
  // owner, 29 Nov 2026: Phantom's Lighthouse instructions broke every wallet-paid registration; the builder pays now
  const P = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih", S = "Sponsor1111111111111111111111111111111111111", A = "Authority111111111111111111111111111111111111";
  const meta = (pubkey, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });
  const register = { programId: P, keys: [meta(P), meta("Gdxf"), meta("2zsk"), meta(S, true, true), meta(A), meta("Trader", false, true), meta("11111111111111111111111111111111")] };
  const onboard = { programId: P, keys: [meta(P), meta("Onboarder", true), meta("Trader", false, true)] };
  assert.equal(sponsoredRegisterSafe([register, onboard], S, P), true);
  assert.equal(sponsoredRegisterSafe([register, onboard, onboard], S, P), false, "a third instruction");
  assert.equal(sponsoredRegisterSafe([{ ...register, programId: "Other" }, onboard], S, P), false, "another program");
  assert.equal(sponsoredRegisterSafe([register, { ...onboard, keys: [...onboard.keys, meta(S, false, true)] }], S, P), false, "the sponsor twice");
  assert.equal(sponsoredRegisterSafe([{ ...register, keys: register.keys.map((k) => (k.pubkey === S ? meta(S, false, true) : k)) }, onboard], S, P), false, "the sponsor not as a signing payer");
  assert.equal(sponsoredRegisterSafe([onboard], S, P), false, "the sponsor not there at all");
});

test("payerPlan: the one-off payer opens the account and ends at exactly zero", async () => {
  const { payerPlan, openPrice, OPEN_CU, OPEN_PRIORITY, OPEN_PRIORITY_MAX } = await import("./server.mjs");
  const rent = 27_879_040, base = rent + 2 * 5000;
  // empty: the wallet sends the rent, two signatures and the priority fee
  assert.deepEqual(payerPlan(0, rent), { step: "fund", lamports: base + OPEN_PRIORITY, target: base + OPEN_PRIORITY });
  // part of it there (an earlier transfer, a failed try that paid its fee): only the rest
  assert.equal(payerPlan(base, rent).step, "fund");
  assert.equal(payerPlan(base, rent).lamports, OPEN_PRIORITY);
  // funded: the priority fee is what is left over the rent and the signatures, so the payer ends at zero
  const open = payerPlan(base + OPEN_PRIORITY, rent);
  assert.deepEqual(open, { step: "open", priority: OPEN_PRIORITY, target: base + OPEN_PRIORITY });
  assert.equal(payerPlan(base + OPEN_PRIORITY + 1234, rent).priority, OPEN_PRIORITY + 1234);
  // the priority fee Solana charges, ceil(units × price / 1e6), comes out at exactly that remainder
  for (const p of [open.priority, OPEN_PRIORITY + 1234, OPEN_PRIORITY_MAX, 20_001]) {
    assert.equal(Math.ceil((OPEN_CU * openPrice(p)) / 1_000_000), p);
  }
  // much more than needed (two transfers landed): the extra goes back first, the payer paying that fee itself
  const trim = payerPlan(base + OPEN_PRIORITY + 30_000_000, rent);
  assert.equal(trim.step, "trim");
  assert.equal(base + OPEN_PRIORITY + 30_000_000 - trim.lamports - 5000, trim.target);
  // three signers: one more base fee
  assert.equal(payerPlan(0, rent, 3).lamports, rent + 15_000 + OPEN_PRIORITY);
});

test("traderBytes: the trader account's size from Phoenix's maxPositions (seen on chain: 32 → 1,520, 128 → 5,360)", async () => {
  const { traderBytes } = await import("./server.mjs");
  assert.equal(traderBytes(32), 1520);
  assert.equal(traderBytes(128), 5360);
  assert.equal(traderBytes(undefined), 5360);
  assert.equal(traderBytes(-1), 5360);
  assert.equal(traderBytes(1e9), 5360);
});

test("payerRegisterSafe: Phoenix's own registration, the payer key paying, the wallet signing nothing", async () => {
  const { payerRegisterSafe } = await import("./server.mjs");
  const prog = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih", payer = "Payer1111111111111111111111111111111111111", wallet = "Wallet111111111111111111111111111111111111";
  const onboarder = "EzkM8YbCkBLaCqX2cdxtMyxfTLpKui3mWQWnhe5w2P4Z";
  // the shape Phoenix built on 30 Nov 2026 with a throwaway payer
  const built = [
    { programAddress: prog, accounts: [{ address: prog }, { address: payer, isSigner: true, isWritable: true }, { address: wallet, isSigner: false, isWritable: false }] },
    { programAddress: prog, accounts: [{ address: prog }, { address: onboarder, isSigner: true, isWritable: false }] },
  ];
  assert.equal(payerRegisterSafe(built, payer, wallet), true);
  // the wallet asked to sign: no (a wallet guard would change it, and the wallet is not meant to sign here)
  const walletSigns = JSON.parse(JSON.stringify(built));
  walletSigns[0].accounts[2].isSigner = true;
  assert.equal(payerRegisterSafe(walletSigns, payer, wallet), false);
  // another program, or the payer somewhere other than as the payer: no
  assert.equal(payerRegisterSafe([{ ...built[0], programAddress: "11111111111111111111111111111111" }], payer, wallet), false);
  const payerTwice = JSON.parse(JSON.stringify(built));
  payerTwice[1].accounts.push({ address: payer, isSigner: false, isWritable: true });
  assert.equal(payerRegisterSafe(payerTwice, payer, wallet), false);
});

test("a sponsored activation is paid back to the cent, in a USDC transfer the wallet signs", async () => {
  const { repayAtoms, usdcTransferIx, ataOf, TOKEN_PROGRAM_ID, USDC_MINT } = await import("./rentsponsor.mjs");
  // 0.02788 SOL at $69.95 = $1.9502… → $1.96
  assert.equal(repayAtoms(27_880_000, 69.95), 1_960_000);
  assert.equal(repayAtoms(28_000_000, 70), 1_960_000);
  assert.equal(repayAtoms(0, 70), 0);
  assert.equal(repayAtoms(28_000_000, null), 0);
  const wallet = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
  const sponsor = "Vote111111111111111111111111111111111111111";
  const ix = usdcTransferIx(wallet, sponsor, 1_960_000);
  assert.equal(ix.programId.toBase58(), TOKEN_PROGRAM_ID.toBase58());
  assert.equal(ix.data[0], 12, "TransferChecked");
  assert.equal(ix.data.readBigUInt64LE(1), 1_960_000n);
  assert.equal(ix.data[9], 6, "USDC decimals");
  assert.equal(ix.keys[0].pubkey.toBase58(), ataOf(wallet).toBase58());
  assert.equal(ix.keys[1].pubkey.toBase58(), USDC_MINT.toBase58());
  assert.equal(ix.keys[2].pubkey.toBase58(), ataOf(sponsor).toBase58());
  assert.equal(ix.keys[3].pubkey.toBase58(), wallet);
  assert.deepEqual(ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58()), [wallet], "only the wallet signs, the sponsor key is never in it");
  assert.throws(() => usdcTransferIx(wallet, sponsor, 0));
});

test("a deposit is trimmed so the repayment fits the wallet, and refused when under a dollar would be left", async () => {
  const { fitDepositWithRepay } = await import("./rentsponsor.mjs");
  assert.deepEqual(fitDepositWithRepay(100_000_000n, 1_960_000, 200_000_000n), { ok: true, depositAtoms: 100_000_000n, trimmed: false });
  assert.deepEqual(fitDepositWithRepay(100_000_000n, 1_960_000, 100_000_000n), { ok: true, depositAtoms: 98_040_000n, trimmed: true });
  assert.deepEqual(fitDepositWithRepay(5_000_000n, 1_960_000, 2_500_000n), { ok: false });
  assert.deepEqual(fitDepositWithRepay(5_000_000n, 0, 1n), { ok: true, depositAtoms: 5_000_000n, trimmed: false });
});

test("the rent ledger sponsors a wallet once, caps a day, survives a restart and forgets a debt only when paid", async () => {
  const { createRentLedger } = await import("./rentsponsor.mjs");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(tmpdir() + "/rent-");
  const file = dir + "/ledger.json";
  let t = Date.UTC(2026, 10, 29, 10);
  const a = createRentLedger(file, () => t);
  assert.equal(a.canSponsor("W1", 2), true);
  a.recordSponsored("W1", 27_880_000, 1_960_000, "sig1");
  assert.equal(a.canSponsor("W1", 2), false, "never twice for one wallet");
  a.recordSponsored("W2", 27_880_000, 1_960_000, "sig2");
  assert.equal(a.canSponsor("W3", 2), false, "daily cap");
  t += 86_400_000;
  assert.equal(a.canSponsor("W3", 2), true, "a new day");
  assert.equal(a.owedAtoms("W1"), 1_960_000);
  const b = createRentLedger(file, () => t);
  assert.equal(b.owedAtoms("W1"), 1_960_000, "kept across a restart");
  b.markBuilt("W1");
  assert.ok(b.get("W1").builtAt);
  assert.equal(b.owedAtoms("W1"), 1_960_000, "built is not paid");
  b.markPaid("W1", "paysig");
  assert.equal(b.owedAtoms("W1"), 0);
  assert.equal(createRentLedger(file, () => t).owedAtoms("W1"), 0);
  assert.equal(b.owedAtoms("nobody"), 0);
  rmSync(dir, { recursive: true, force: true });
});
