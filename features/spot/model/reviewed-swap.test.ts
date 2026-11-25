import assert from "node:assert/strict";
import test from "node:test";
import { PublicKey } from "@solana/web3.js";
import { reviewedSwap } from "./reviewed-swap.ts";

const owner = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZrfxjmdZse", sol = "So11111111111111111111111111111111111111112";
const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", token = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const jup = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const assoc = (mint: string) => PublicKey.findProgramAddressSync([new PublicKey(owner).toBuffer(), new PublicKey(token).toBuffer(), new PublicKey(mint).toBuffer()], new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"))[0].toBase58();
const data = Buffer.alloc(39);
Buffer.from("bb64facc31c4af14", "hex").copy(data); data.writeBigUInt64LE(1000n, 8); data.writeBigUInt64LE(2000n, 16); data.writeUInt16LE(50, 24); data.writeUInt32LE(1, 30);
const ix = { programId: jup, data: data.toString("base64"), accounts: [owner, assoc(sol), assoc(usdc), sol, usdc, token, token, jup, jup, jup].map((pubkey, i) => ({ pubkey, isSigner: i === 0 })) };
const q = { inputMint: sol, outputMint: usdc, inAmount: "1000", outAmount: "2000", otherAmountThreshold: "1990", slippageBps: 50 };
test("order review requires the displayed limits, owner's ATAs and only recognized instructions", () => {
  const ins = { swapInstruction: ix };
  assert.ok(reviewedSwap(ins, q, owner, 0));
  for (const bad of [{ ...q, inAmount: "999" }, { ...q, outAmount: "2001" }, { ...q, slippageBps: 49 }, { ...q, otherAmountThreshold: "1991" }]) assert.equal(reviewedSwap(ins, bad, owner, 0), false);
  const other = structuredClone(ix); other.accounts[2].pubkey = assoc(sol);
  assert.equal(reviewedSwap({ swapInstruction: other }, q, owner, 0), false);
  assert.equal(reviewedSwap({ ...ins, otherInstructions: [ix] }, q, owner, 0), false);
  assert.equal(reviewedSwap({ ...ins, setupInstructions: [ix] }, q, owner, 0), false);
  const priorityFee = { programId: "ComputeBudget111111111111111111111111111111", data: "A+gDAAAAAAAA", accounts: [] };
  assert.equal(reviewedSwap({ ...ins, computeBudgetInstructions: [priorityFee] }, q, owner, 0), false);
});
