import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, MessageV0, PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import { isTrustedEmbeddedOrderWire, onceForOrder } from "./order-confirmation.ts";
test("each click is single use, including overlapping and failed signing attempts", async () => {
  const bytes = new Uint8Array(1); let called = 0;
  const sign = onceForOrder(async b => { called++; return b; }, () => true, Date.now() + 30000);
  const pending = sign(bytes); await assert.rejects(sign(bytes)); await pending; assert.equal(called, 1);
  const failed = onceForOrder(async () => { throw Error("declined"); }, () => true, Date.now() + 30000);
  await assert.rejects(failed(bytes), /declined/); await assert.rejects(failed(bytes), /expired/);
});
test("wallet changes and expired orders cannot use a captured click", async () => {
  const bytes = new Uint8Array(); let called = false;
  for (const [valid, exp] of [[false, Infinity], [true, Date.now()]] as const) {
    const sign = onceForOrder(async b => { called = true; return b; }, () => valid, exp);
    await assert.rejects(sign(bytes));
  }
  assert.equal(called, false);
});
test("isTrustedEmbeddedOrderWire allows Phoenix/Jupiter/GMX trading & registration txs and blocks plain external transfers", () => {
  const user = Keypair.generate().publicKey;
  const onboarder = Keypair.generate().publicKey;
  const bh = "11111111111111111111111111111111";
  const phxProg = new PublicKey("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih");

  const regTx = new Transaction({ feePayer: user, recentBlockhash: bh });
  regTx.add(new TransactionInstruction({
    programId: phxProg,
    keys: [
      { pubkey: user, isSigner: true, isWritable: true },
      { pubkey: onboarder, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([1, 2, 3]),
  }));
  assert.equal(isTrustedEmbeddedOrderWire(regTx.serialize({ requireAllSignatures: false, verifySignatures: false }), user.toBase58()), true);

  const sendTx = new Transaction({ feePayer: user, recentBlockhash: bh });
  sendTx.add(SystemProgram.transfer({ fromPubkey: user, toPubkey: onboarder, lamports: 1_000_000 }));
  assert.equal(isTrustedEmbeddedOrderWire(sendTx.serialize({ requireAllSignatures: false, verifySignatures: false }), user.toBase58()), false);

  // Jupiter Trigger (Limit / TP / SL), DFlow, PumpSwap, Meteora, Raydium all sign 0-popup
  for (const prog of [
    "jupoNjAxXgZ4rjzxzPMP4oxduvQsQtZzyknqvzYNrNu",
    "DF1ow4tspfHX9JwWJsAb9epbkA8hkxSEAtxMWoS5cbG5",
    "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA",
    "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo",
    "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK",
  ]) {
    const tx = new Transaction({ feePayer: user, recentBlockhash: "11111111111111111111111111111111" }).add(
      new TransactionInstruction({ programId: new PublicKey(prog), keys: [{ pubkey: user, isSigner: true, isWritable: true }], data: Buffer.from([1]) }),
    );
    assert.equal(isTrustedEmbeddedOrderWire(tx.serialize({ requireAllSignatures: false, verifySignatures: false }), user.toBase58()), true, prog);
  }

  // V0 transaction with Address Lookup Table resolving a secondary helper program still signs 0-popup when an authorized venue is present
  const altKey = Keypair.generate().publicKey;
  const jupProg = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
  const v0Msg = new MessageV0({
    header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
    staticAccountKeys: [user, jupProg],
    recentBlockhash: "11111111111111111111111111111111",
    compiledInstructions: [
      { programIdIndex: 1, accountKeyIndexes: [0], data: Uint8Array.from([1]) },
      { programIdIndex: 2, accountKeyIndexes: [0], data: Uint8Array.from([2]) },
    ],
    addressTableLookups: [{ accountKey: altKey, writableIndexes: [], readonlyIndexes: [0] }],
  });
  const v0Tx = new VersionedTransaction(v0Msg);
  assert.equal(isTrustedEmbeddedOrderWire(v0Tx.serialize(), user.toBase58()), true);

  // V0 ALT transaction WITHOUT any authorized venue program must still be rejected
  const badV0Msg = new MessageV0({
    header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
    staticAccountKeys: [user, SystemProgram.programId],
    recentBlockhash: "11111111111111111111111111111111",
    compiledInstructions: [
      { programIdIndex: 1, accountKeyIndexes: [0], data: Uint8Array.from([1]) },
      { programIdIndex: 2, accountKeyIndexes: [0], data: Uint8Array.from([2]) },
    ],
    addressTableLookups: [{ accountKey: altKey, writableIndexes: [], readonlyIndexes: [0] }],
  });
  const badV0Tx = new VersionedTransaction(badV0Msg);
  assert.equal(isTrustedEmbeddedOrderWire(badV0Tx.serialize(), user.toBase58()), false);
});
