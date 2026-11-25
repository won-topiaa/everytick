/**
 * Sending SOL or a token from the wallet sheet: one transaction the wallet signs. A token goes to the recipient's
 * associated account, which is made in the same transaction when it does not exist yet (the sender pays its rent,
 * about 0.002 SOL, as every wallet does). Rules without the chain: ./model/send.ts.
 */
import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction, TransactionInstruction} from "@solana/web3.js";
import { Buffer } from "buffer";
import { SOL_MINT } from "./model/send";

const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN22 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

export const ataOf = (owner: PublicKey, mint: PublicKey, program: PublicKey) =>
  PublicKey.findProgramAddressSync([owner.toBuffer(), program.toBuffer(), mint.toBuffer()], ATA_PROGRAM)[0];

export function sendSource(owner: string, mint: string, program: "spl" | "token-2022") {
  return ataOf(new PublicKey(owner), new PublicKey(mint), program === "token-2022" ? TOKEN22 : TOKEN);
}

export function buildSend(o: { from: string; to: string; mint: string; units: bigint; decimals: number; program: "spl" | "token-2022"; blockhash: string }): Transaction {
  const from = new PublicKey(o.from), to = new PublicKey(o.to);
  const tx = new Transaction({ feePayer: from, recentBlockhash: o.blockhash });
  // a small priority fee so it lands in a busy minute (about 0.00001 SOL)
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: o.mint === SOL_MINT ? 1_000 : 60_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: o.mint === SOL_MINT ? 2_000_000 : 150_000 }));
  if (o.mint === SOL_MINT) {
    tx.add(SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports: o.units }));
    return tx;
  }
  const mint = new PublicKey(o.mint), program = o.program === "token-2022" ? TOKEN22 : TOKEN;
  const src = sendSource(o.from, o.mint, o.program), dst = ataOf(to, mint, program);
  // create the recipient's account if it is not there (idempotent: nothing happens when it is)
  tx.add(new TransactionInstruction({
    programId: ATA_PROGRAM, data: Buffer.from([1]),
    keys: [
      { pubkey: from, isSigner: true, isWritable: true }, { pubkey: dst, isSigner: false, isWritable: true }, { pubkey: to, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: program, isSigner: false, isWritable: false },
    ],
  }));
  const data = Buffer.alloc(10);
  data[0] = 12; // TransferChecked
  data.writeBigUInt64LE(o.units, 1);
  data[9] = o.decimals;
  tx.add(new TransactionInstruction({
    programId: program, data,
    keys: [{ pubkey: src, isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false }, { pubkey: dst, isSigner: false, isWritable: true }, { pubkey: from, isSigner: true, isWritable: false }],
  }));
  return tx;
}
