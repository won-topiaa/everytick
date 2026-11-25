/**
 * Delegate keys for Everytick Maker, encrypted at rest with AES-256-GCM.
 *
 * The master key comes from MAKER_MASTER_KEY (32 bytes, base64), which on AWS lives in SSM Parameter Store
 * as a SecureString and reaches the service through its systemd EnvironmentFile. The owner's wallet is
 * bound into each ciphertext as associated data, so a key row copied to another owner does not decrypt.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { Keypair } from "@solana/web3.js";

function master() {
  const raw = process.env.MAKER_MASTER_KEY || "";
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("MAKER_MASTER_KEY must be 32 bytes, base64");
  return key;
}

export function sealSecret(secret, owner, key = master()) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from("everytick-maker:" + owner));
  const body = Buffer.concat([c.update(Buffer.from(secret)), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(".");
}

export function openSecret(sealed, owner, key = master()) {
  const [v, iv, tag, body] = String(sealed).split(".");
  if (v !== "v1" || !iv || !tag || !body) throw new Error("bad sealed key");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  d.setAAD(Buffer.from("everytick-maker:" + owner));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]);
}

/** A new delegate for one owner: the public key and its sealed secret. */
export function newDelegate(owner, key = master()) {
  const kp = Keypair.generate();
  return { pubkey: kp.publicKey.toBase58(), sealed: sealSecret(kp.secretKey, owner, key) };
}

export function delegateKeypair(sealed, owner, key = master()) {
  return Keypair.fromSecretKey(new Uint8Array(openSecret(sealed, owner, key)));
}
