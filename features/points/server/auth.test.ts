import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { signInMessage, verifyEd25519 } from "./auth.ts";

test("a signature matches the sign-in message and a changed byte does not", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" });
  const raw = new Uint8Array((der as Buffer).subarray(-32));
  const message = new TextEncoder().encode(signInMessage("Wallet", "abc", "2026-01-01T00:00:00.000Z"));
  const signature = new Uint8Array(sign(null, Buffer.from(message), privateKey));
  assert.equal(verifyEd25519(message, signature, raw), true);
  signature[0] ^= 1;
  assert.equal(verifyEd25519(message, signature, raw), false);
});
