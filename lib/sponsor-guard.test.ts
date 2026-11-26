import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  MAX_SPONSORED_GAS_LAMPORTS,
  SponsorBudget,
  isSponsorUntouched,
  parseSponsorKeypair,
  verifyAutoFuelSponsorNet,
} from "./sponsor-guard.ts";

test("parseSponsorKeypair validates 64-byte JSON secret arrays and rejects garbage", () => {
  const kp = Keypair.generate();
  const parsed = parseSponsorKeypair(JSON.stringify(Array.from(kp.secretKey)));
  assert.ok(parsed);
  assert.equal(parsed.publicKey.toBase58(), kp.publicKey.toBase58());
  assert.equal(parseSponsorKeypair(""), null);
  assert.equal(parseSponsorKeypair("not-json"), null);
  assert.equal(parseSponsorKeypair("[1,2,3]"), null);
});

test("isSponsorUntouched blocks any instruction that references the sponsor pubkey", () => {
  const sponsor = Keypair.generate().publicKey;
  const user = Keypair.generate().publicKey;
  const other = Keypair.generate().publicKey;

  const safeIx = SystemProgram.transfer({ fromPubkey: user, toPubkey: other, lamports: 1000 });
  const drainIx = SystemProgram.transfer({ fromPubkey: sponsor, toPubkey: user, lamports: 1000 });

  assert.equal(isSponsorUntouched([safeIx], sponsor), true);
  assert.equal(isSponsorUntouched([safeIx, drainIx], sponsor), false);
});

test("verifyAutoFuelSponsorNet ensures atomic rent repay succeeded and bounds gas loss", () => {
  const pre = 1_000_000_000;
  assert.equal(verifyAutoFuelSponsorNet(pre, pre - 55_000), true);
  assert.equal(verifyAutoFuelSponsorNet(pre, pre - MAX_SPONSORED_GAS_LAMPORTS), true);
  assert.equal(verifyAutoFuelSponsorNet(pre, pre - 2_100_000), false);
  assert.equal(verifyAutoFuelSponsorNet(pre, -1), false);
  assert.equal(verifyAutoFuelSponsorNet(0, 0), false);
});

test("SponsorBudget enforces per-wallet, global, per-tx caps and daily rollover", () => {
  const b = new SponsorBudget(500_000, 200_000, 2);
  const w1 = new PublicKey(Keypair.generate().publicKey).toBase58();
  const w2 = new PublicKey(Keypair.generate().publicKey).toBase58();
  const day1 = 1_700_000_000_000;

  assert.equal(b.canSpend(w1, 100_000, day1), true);
  b.record(w1, 100_000, day1);
  assert.equal(b.canSpend(w1, 100_000, day1), true);
  b.record(w1, 100_000, day1);
  assert.equal(b.canSpend(w1, 50_000, day1), false);
  assert.equal(b.canSpend(w2, 200_000, day1), true);
  b.record(w2, 200_000, day1);
  assert.equal(b.globalRemaining(day1), 100_000);
  assert.equal(b.canSpend(w2, 150_000, day1), false);
  assert.equal(b.canSpend(w2, MAX_SPONSORED_GAS_LAMPORTS + 1, day1), false);
  const day2 = day1 + 86_400_000;
  assert.equal(b.canSpend(w1, 100_000, day2), true);
  assert.equal(b.globalRemaining(day2), 500_000);
});
