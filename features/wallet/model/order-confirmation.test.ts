import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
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

  for (const prog of [
    "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH",
    "MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA",
    "jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi",
    "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
  ]) {
    const tx = new Transaction({ feePayer: user, recentBlockhash: bh });
    tx.add(new TransactionInstruction({
      programId: new PublicKey(prog),
      keys: [{ pubkey: user, isSigner: true, isWritable: true }],
      data: Buffer.from([1]),
    }));
    assert.equal(isTrustedEmbeddedOrderWire(tx.serialize({ requireAllSignatures: false, verifySignatures: false }), user.toBase58()), true);
  }
});
