import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { KEY_DAYS, issuedSecOf, keyFrom, keyMessage, makeKey, readKey, signatureBytes } from "./key.ts";
import { readTx } from "./txcheck.ts";

const S = "s".repeat(40), W = "14s1CkKj8VUZGjW3jeRAA1KLLHuzbULDczRUmHjQEko", NOW = 1_800_000_000_000, SEC = NOW / 1000;

test("a key reads back to its wallet; another secret, a changed wallet or a changed time do not", () => {
  const k = makeKey(W, SEC, S);
  const r = readKey(k, S, NOW);
  assert.ok(r.ok && r.wallet === W && r.expiresSec === SEC + KEY_DAYS * 86400);
  assert.equal(readKey(k, "t".repeat(40), NOW).ok, false);
  assert.equal(readKey(k.replace(W, "9" + W.slice(1)), S, NOW).ok, false);
  assert.equal(readKey(k.replace("_" + SEC + "_", "_" + (SEC + 1) + "_"), S, NOW).ok, false);
  assert.equal(readKey(null, S, NOW).ok === false && (readKey(null, S, NOW) as { code: string }).code, "no_key");
  assert.equal((readKey(k, "", NOW) as { code: string }).code, "bad_key");
});
test("a key ends after its days, and one dated in the future is refused", () => {
  const k = makeKey(W, SEC, S);
  assert.equal((readKey(k, S, NOW + KEY_DAYS * 86_400_000) as { code: string }).code, "expired_key");
  assert.equal(readKey(k, S, NOW + KEY_DAYS * 86_400_000 - 1000).ok, true);
  assert.equal(readKey(makeKey(W, SEC + 3600, S), S, NOW).ok, false);
});
test("the key comes from Bearer or X-API-Key", () => {
  const h = (o: Record<string, string>) => ({ get: (n: string) => o[n] ?? null });
  assert.equal(keyFrom(h({ authorization: "Bearer etk_x" })), "etk_x");
  assert.equal(keyFrom(h({ "x-api-key": " etk_y " })), "etk_y");
  assert.equal(keyFrom(h({})), null);
});
test("a request's time must be within five minutes; the message names the wallet, the time and what the key cannot do", () => {
  assert.equal(issuedSecOf(new Date(NOW - 60_000).toISOString(), NOW), SEC - 60);
  assert.equal(issuedSecOf(new Date(NOW - 6 * 60_000).toISOString(), NOW), null);
  assert.equal(issuedSecOf(12, NOW), null);
  const m = keyMessage(W, "2027-01-15T08:00:00.000Z");
  assert.ok(m.includes(W) && m.includes("2027-01-15T08:00:00.000Z") && /cannot move funds/.test(m));
});
test("a signature from a real ed25519 key, in base58 and base64, verifies against the message", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const msg = Buffer.from(keyMessage(W, "x"));
  const sig = crypto.sign(null, msg, privateKey);
  const b64 = sig.toString("base64");
  assert.deepEqual(signatureBytes(b64), new Uint8Array(sig));
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = BigInt("0x" + sig.toString("hex")), s = "";
  while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; }
  for (const b of sig) { if (b !== 0) break; s = "1" + s; }
  assert.deepEqual(signatureBytes(s), new Uint8Array(sig));
  assert.equal(signatureBytes("short"), null);
  assert.ok(crypto.verify(null, msg, publicKey, Buffer.from(signatureBytes(s)!)));
});

function wire(sigCount: number, versioned: boolean, payer: number, signed: boolean) {
  const parts: number[] = [sigCount];
  for (let i = 0; i < sigCount; i++) parts.push(...new Array(64).fill(i === 0 && signed ? 7 : 0));
  if (versioned) parts.push(0x80);
  parts.push(1, 0, 1, 2); // header, two keys
  parts.push(...new Array(32).fill(payer), ...new Array(32).fill(9));
  parts.push(...new Array(32).fill(0), 0, 0); // blockhash, no instructions
  return new Uint8Array(parts);
}
test("the fee payer is the first key, in legacy and versioned transactions; signed is the first signature", () => {
  for (const v of [false, true]) {
    const r = readTx(wire(1, v, 5, true));
    assert.ok(r.ok && r.feePayer.every((x) => x === 5) && r.signed);
  }
  const u = readTx(wire(2, true, 3, false));
  assert.ok(u.ok && !u.signed && u.feePayer[0] === 3);
  // two signers: the second key signed, the first did not
  const w2 = wire(2, true, 3, false); w2.set(new Array(64).fill(4), 1 + 64);
  w2[1 + 128 + 1] = 2; // two required signatures
  const s2 = readTx(w2);
  assert.ok(s2.ok && s2.signers.length === 2 && !s2.signers[0].signed && s2.signers[1].signed && s2.signers[1].key[0] === 9);
  assert.equal(readTx(new Uint8Array([0])).ok, false);
  assert.equal(readTx(new Uint8Array([1, 2, 3])).ok, false);
});
