import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { orderReceipt, confirmation } from "./receipt.ts";

test("legacy and v0 receipts bind the exact message and linked signer, before chain confirmation", () => {
  const owner = Keypair.generate(), recipient = Keypair.generate();
  const address = owner.publicKey.toBase58();
  for (const version of ["legacy","v0"]) {
    const message = new TransactionMessage({payerKey:owner.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58(),
      instructions:[SystemProgram.transfer({fromPubkey:owner.publicKey,toPubkey:recipient.publicKey,lamports:1})]});
    const tx = new VersionedTransaction(version === "v0" ? message.compileToV0Message() : message.compileToLegacyMessage());
    const wire = () => Buffer.from(tx.serialize()).toString("base64");
    const expected = orderReceipt(wire(), address, false);
    assert.ok(expected); assert.equal(orderReceipt(wire(), address, true), null);
    tx.sign([owner]);
    assert.equal(orderReceipt(wire(), address, true)?.digest, expected.digest);
    assert.ok(orderReceipt(wire(), address, true)?.signature);
    assert.equal(orderReceipt(wire(), recipient.publicKey.toBase58(), true), null);
    tx.message.recentBlockhash = Keypair.generate().publicKey.toBase58();
    assert.equal(orderReceipt(wire(), address, true), null);
  }
  assert.equal(confirmation(null), null);
  assert.equal(confirmation({err:null,confirmationStatus:"processed"}), null);
  assert.equal(confirmation({err:null,confirmationStatus:"confirmed"}), "sent");
  assert.equal(confirmation({err:{},confirmationStatus:"finalized"}), "failed");
});
