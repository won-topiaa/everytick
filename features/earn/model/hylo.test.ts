import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { accountsOf, decodeExoPair, pythPrice, decodeRegistry, earnApy, EHYUSD_MINT, exoLeverMintOf, HYUSD_MINT, leverCost, leverOf, routeData, XSOL_MINT, yearly } from "./hylo.ts";

test("the mints derived from the IDL's seeds are the ones trading on Solana", () => {
  // as Jupiter's token list has them (verified), 17 Nov 2026
  assert.equal(HYUSD_MINT, "5YMkXAYccHSGnHn9nob9xEvv6Pvka9DZWH7nTbotTu9E");
  assert.equal(XSOL_MINT, "4sWNB8zGWHkh6UnmwiEtzNxL4XrN7uK9tosbESbJFfVs");
  assert.equal(EHYUSD_MINT, "HnnGv3HrSqjRpgdFmx7vQGjntNEoex1SU4e9Lxcxuihz");
  // xBTC sits on cbBTC; the router's registry lists the same mint
  assert.equal(exoLeverMintOf("cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij"), "2zCo6bUowJMvr89ajxuWsPadAqJ2F9akCkxumNsSdgsL");
});

test("an instruction's accounts come out in the IDL's order, derived where the IDL says how", () => {
  const user = "FBQ23w6WVetKYJMLCrtxqPn9pKg9rZbB8GcW4MT63YzA";
  const m = accountsOf("exchange", "mint_stablecoin_usdc", { user, user_stablecoin_ta: user, user_usdc_ta: user, usdc_usd_pyth_feed: user });
  assert.equal(m.length, 18);
  assert.deepEqual(m[0], { pubkey: user, isSigner: true, isWritable: false });
  assert.equal(m[12].pubkey, HYUSD_MINT); // stablecoin_mint, seeds "hyUSD"
  assert.equal(m[13].pubkey, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"); // usdc_mint, a fixed address
  assert.equal(m[17].pubkey, "HYEXCHtHkBagdStcJCp3xbbb9B7sdMdWXFNj6mdsG4hn"); // program, for the event log
  // an account nobody gave and nothing derives is refused, not guessed
  assert.throws(() => accountsOf("exchange", "mint_stablecoin_usdc", { user }), /no user_stablecoin_ta/);
});

test("the router's data: discriminator, both mints, amount, then the slippage option", () => {
  const plain = routeData(HYUSD_MINT, XSOL_MINT, 1_500_000n);
  assert.equal(plain.length, 81);
  assert.deepEqual([...plain.subarray(0, 8)], [187, 100, 250, 204, 49, 196, 175, 20]);
  assert.equal(new PublicKey(plain.subarray(8, 40)).toBase58(), HYUSD_MINT);
  assert.equal(plain.readBigUInt64LE(72), 1_500_000n);
  assert.equal(plain[80], 0);
  const slip = routeData(HYUSD_MINT, XSOL_MINT, 1_500_000n, { expected: 80_000_000n, decimals: 6, bps: 50 });
  assert.equal(slip.length, 99);
  assert.equal(slip[80], 1);
  assert.equal(slip.readBigUInt64LE(81), 80_000_000n); assert.equal(slip.readInt8(89), -6);
  assert.equal(slip.readBigUInt64LE(90), 50n); assert.equal(slip.readInt8(98), -4);
});

test("the registry and a pair account decode at the IDL's offsets", () => {
  const reg = Buffer.alloc(16 + 64 * 64);
  reg[8] = 1;
  new PublicKey("cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij").toBuffer().copy(reg, 16);
  new PublicKey("2zCo6bUowJMvr89ajxuWsPadAqJ2F9akCkxumNsSdgsL").toBuffer().copy(reg, 48);
  assert.deepEqual(decodeRegistry(reg), [{ collateral: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", lever: "2zCo6bUowJMvr89ajxuWsPadAqJ2F9akCkxumNsSdgsL" }]);
  const pair = Buffer.alloc(405);
  pair.writeBigUInt64LE(1_447_309_182_105n, 134); pair.writeInt8(-6, 142);  // hyUSD it backs
  pair.writeBigUInt64LE(1088n, 161);                                       // last harvest epoch
  pair.writeBigUInt64LE(637_982_197n, 178); pair.writeInt8(-6, 186);      // hyUSD paid to the pool
  pair.writeBigUInt64LE(500n, 277); pair.writeInt8(-4, 285);              // the protocol's 5% of it
  const d = decodeExoPair(pair);
  assert.equal(Math.round(d.stable), 1_447_309);
  assert.equal(d.harvestEpoch, 1088);
  assert.ok(Math.abs(d.toPool - 637.982197) < 1e-6);
  assert.ok(Math.abs(d.borrowFee - 0.05) < 1e-12);
  assert.equal(d.paused, false);
});

test("leverage: the pool's value over what is left after its dollars", () => {
  const l = leverOf(3_000_000, 1_500_000, 1_000_000)!;
  assert.equal(l.nav, 1.5);
  assert.equal(l.leverage, 2);
  assert.equal(l.ratio, 2);
  assert.equal(leverOf(1_000, 1_000, 10), null); // nothing left for the token: no price to show
});

test("the earn pool's rate counts only the streams harvested at the latest epoch", () => {
  // 17 Nov 2026: staking 1,806 hyUSD and four borrow streams at epoch 1088, 17.13M in the pool
  const r = earnApy(17_128_753, [{ epoch: 1088, toPool: 1806.02 }, { epoch: 1088, toPool: 637.98 }, { epoch: 1088, toPool: 408.31 }, { epoch: 1088, toPool: 450.12 }, { epoch: 1087, toPool: 9999 }]);
  assert.ok(Math.abs(r - yearly(3302.43 / 17_128_753)) < 1e-12);
  assert.ok(r > 0.035 && r < 0.036);
  assert.equal(earnApy(0, [{ epoch: 1, toPool: 1 }]), 0);
});

test("a leverage token's yearly cost is its borrow stream before the protocol's share, over its value", () => {
  assert.ok(Math.abs(leverCost(95, 0.05, 1_000_000) - (100 / 1_000_000) * 182) < 1e-12);
  assert.equal(leverCost(0, 0.05, 1_000_000), 0);
});

test("a Pyth price account reads at the message's offsets, for either verification level", () => {
  const full = Buffer.alloc(134);
  full[40] = 1; // Full: one byte
  full.writeBigInt64LE(6_450_389_941_570n, 41 + 32); full.writeInt32LE(-8, 41 + 48); full.writeBigInt64LE(1_794_882_354n, 41 + 52);
  assert.deepEqual(pythPrice(full), { price: 64503.8994157, at: 1_794_882_354 });
  const partial = Buffer.alloc(135);
  partial[40] = 0; partial[41] = 3; // Partial { num_signatures }: two bytes
  partial.writeBigInt64LE(6_866_405_011n, 42 + 32); partial.writeInt32LE(-8, 42 + 48);
  assert.ok(Math.abs(pythPrice(partial)!.price - 68.66405011) < 1e-9);
  assert.equal(pythPrice(Buffer.alloc(20)), null);
});
