import { createPublicKey, verify } from "node:crypto";
import { PublicKey } from "@solana/web3.js";

export function verifyEd25519(message: Uint8Array, signature: Uint8Array, publicKey: Uint8Array) {
  if (publicKey.length !== 32 || signature.length !== 64) return false;
  try {
    const key = createPublicKey({
      key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(publicKey)]),
      format: "der",
      type: "spki",
    });
    return verify(null, Buffer.from(message), key, Buffer.from(signature));
  } catch {
    return false;
  }
}

export function signInMessage(address: string, nonce: string, issuedAt: string) {
  return [
    "Everytick wants you to sign in.",
    "",
    "Wallet: " + address,
    "Nonce: " + nonce,
    "Issued at: " + issuedAt,
    "",
    "This confirms your wallet. It does not send a transaction.",
  ].join("\n");
}

export function addressOf(value: string) {
  try {
    const key = new PublicKey(value);
    return { address: key.toBase58(), bytes: key.toBytes() };
  } catch {
    return null;
  }
}
