import { Connection, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram } from "@solana/web3.js";
import fs from "fs";
const dep = JSON.parse(fs.readFileSync("/home/claude/everytick-web/lib/deployment.json"));
const c = new Connection("http://127.0.0.1:3101/api/rpc", "confirmed");
const user = new PublicKey("Hxyzgx8DWSkvpFZG7P297ufiQF2Ump5aSKnkhXTvGB27");
const ui = await c.getAccountInfo(user); const auth = new PublicKey(ui.data.subarray(8, 40));
const pos = []; for (let i = 0; i < 16; i++) { const o = 96 + i * 96; const mk = ui.data.subarray(o, o + 32); if (mk.every((x) => !x)) break; pos.push([new PublicKey(mk).toBase58(), ui.data.readBigInt64LE(o + 32)]); }
console.log("probe authority", auth.toBase58(), "cash", ui.data.readBigInt64LE(40), "positions", pos);
const m = dep.markets[0]; const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
for (const [side, ro] of [[0, 0], [1, 1]]) {
  const others = pos.map((p) => p[0]).filter((k) => k !== m.market).map((k) => ({ pubkey: new PublicKey(k), isSigner: false, isWritable: false }));
  const ix = new TransactionInstruction({ programId: new PublicKey(dep.program), data: Buffer.concat([Buffer.from([66, side, ro, 1]), u64(side ? 1 : 200000), u64(5)]), keys: [
    { pubkey: auth, isSigner: true, isWritable: false }, { pubkey: user, isSigner: false, isWritable: true }, { pubkey: new PublicKey(m.market), isSigner: false, isWritable: false },
    { pubkey: new PublicKey(m.fast), isSigner: false, isWritable: true }, { pubkey: new PublicKey(dep.makerSlabs[0]), isSigner: false, isWritable: false }, ...others] });
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 60000 }), ix); tx.feePayer = auth; tx.recentBlockhash = (await c.getLatestBlockhash()).blockhash;
  const body = { jsonrpc: "2.0", id: 1, method: "simulateTransaction", params: [tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }] };
  const j = await fetch("http://127.0.0.1:3101/api/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  console.log(side ? "sell reduce-only" : "buy", "->", JSON.stringify(j.result?.value?.err), "CU", j.result?.value?.unitsConsumed, (j.result?.value?.logs || []).filter(l=>/data|failed|error/i.test(l)).join(" | ").slice(0, 300));
}
