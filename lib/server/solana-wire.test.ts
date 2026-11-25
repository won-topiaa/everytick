import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { readWire } from "./solana-wire.ts";

test("delivery requires every signer and the identical serialized message", () => {
  const owner = Keypair.generate(), cosigner = Keypair.generate();
  for (const version of ["legacy", "v0"]) {
    const message = new TransactionMessage({
      payerKey: owner.publicKey,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
      instructions: [SystemProgram.transfer({ fromPubkey: cosigner.publicKey, toPubkey: owner.publicKey, lamports: 1 })],
    });
    const tx = new VersionedTransaction(version === "v0" ? message.compileToV0Message() : message.compileToLegacyMessage());
    assert.ok(readWire(tx.serialize(), false));
    tx.sign([owner]);
    assert.equal(readWire(tx.serialize(), true), null);
    tx.sign([cosigner]);
    assert.ok(readWire(tx.serialize(), true));
    assert.equal(readWire(Buffer.concat([tx.serialize(), Buffer.of(0)]), true), null);
  }
});
