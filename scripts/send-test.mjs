// End-to-end relay test with a throwaway keypair: airdrop (devnet), create + init a User account, register a session-key
// delegate (IX 42), then send session-signed take_fast orders through /api/send and report receive->confirm latency.
// Usage: HELIUS_RPC=... BASE=http://127.0.0.1:3100 node scripts/send-test.mjs [nTakes]
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, ComputeBudgetProgram, LAMPORTS_PER_SOL } from "@solana/web3.js";
import fs from "fs";
const BASE = process.env.BASE || "http://127.0.0.1:3100";
const dep = JSON.parse(fs.readFileSync(new URL("../lib/deployment.json", import.meta.url)));
const PID = new PublicKey(dep.program);
const rpc = new Connection(process.env.HELIUS_RPC, "confirmed");
const proxy = new Connection(BASE + "/api/rpc", "confirmed");
const N = Number(process.argv[2] || 8);
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
async function send(tx, label) {
  const t0 = Date.now();
  const r = await fetch(BASE + "/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tx: tx.serialize().toString("base64") }) }).then((x) => x.json());
  if (!r.signature) throw new Error(JSON.stringify(r));
  for (;;) { await new Promise((z) => setTimeout(z, 250)); const s = await fetch(BASE + "/api/send/status?sig=" + r.signature).then((x) => x.json());
    if (s.status !== "pending") { console.log(`${label}: ${s.status} server ${s.latencyMs ?? "-"} ms, client ${Date.now() - t0} ms, sends ${s.sends}${s.err ? " err " + JSON.stringify(s.err) : ""} ${r.signature}`); return s; } }
}
const build = async (payer, ixs, cu) => { const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), ...ixs);
  tx.feePayer = payer; tx.recentBlockhash = (await proxy.getLatestBlockhash("confirmed")).blockhash; return tx; };

const owner = Keypair.generate();
console.log("throwaway owner", owner.publicKey.toBase58());
let funded = false;
for (const [name, c] of [["helius", rpc], ["helius", rpc], ["api.devnet.solana.com", new Connection("https://api.devnet.solana.com", "confirmed")]]) {
  for (const amt of [LAMPORTS_PER_SOL, LAMPORTS_PER_SOL / 2]) {
    try { const sig = await c.requestAirdrop(owner.publicKey, amt); await c.confirmTransaction(sig, "confirmed"); console.log(`airdrop ok via ${name}: ${amt / LAMPORTS_PER_SOL} SOL`); funded = true; break; }
    catch (e) { console.log(`airdrop via ${name} failed: ${String(e.message).replace(/api-key=[^&\s]+/g, "api-key=REDACTED").slice(0, 120)}`); await new Promise((z) => setTimeout(z, 2000)); }
  }
  if (funded) break;
}
if (!funded) { console.log("no devnet SOL: stopping"); process.exit(2); }
// 1. user account (seeded, 2048 B) + init_user (12)
const user = await PublicKey.createWithSeed(owner.publicKey, "everytick-user-0", PID);
let tx = await build(owner.publicKey, [
  SystemProgram.createAccountWithSeed({ fromPubkey: owner.publicKey, basePubkey: owner.publicKey, seed: "everytick-user-0", newAccountPubkey: user, lamports: await proxy.getMinimumBalanceForRentExemption(2048), space: 2048, programId: PID }),
  new TransactionInstruction({ programId: PID, keys: [{ pubkey: owner.publicKey, isSigner: true, isWritable: false }, { pubkey: user, isSigner: false, isWritable: true }], data: Buffer.from([12]) })], 30_000);
tx.sign(owner); await send(tx, "init_user");
// 2. session delegate: record (88 B) + set_delegate (42) + fee float
const sess = Keypair.generate(); const rec = await PublicKey.createWithSeed(owner.publicKey, "everytick-session-0", PID);
const slot = await proxy.getSlot();
const d = Buffer.alloc(49); d[0] = 42; sess.publicKey.toBuffer().copy(d, 1); d.writeBigUInt64LE(BigInt(slot + 9000), 33); d.writeBigUInt64LE(1000n, 41);
tx = await build(owner.publicKey, [
  SystemProgram.createAccountWithSeed({ fromPubkey: owner.publicKey, basePubkey: owner.publicKey, seed: "everytick-session-0", newAccountPubkey: rec, lamports: await proxy.getMinimumBalanceForRentExemption(88), space: 88, programId: PID }),
  new TransactionInstruction({ programId: PID, keys: [{ pubkey: owner.publicKey, isSigner: true, isWritable: false }, { pubkey: user, isSigner: false, isWritable: false }, { pubkey: rec, isSigner: false, isWritable: true }], data: d }),
  SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: sess.publicKey, lamports: 20_000_000 })], 40_000);
tx.sign(owner); await send(tx, "set_delegate");
const ri = await proxy.getAccountInfo(rec); console.log("delegate record:", ri && new PublicKey(ri.data.subarray(40, 72)).toBase58() === sess.publicKey.toBase58() ? "session key registered" : "MISSING");
// 3. session-signed take_fast (66) on BTC: no collateral (no faucet) so the program rejects it, but the tx lands and is timed.
const m = dep.markets[0];
const fastInfo = await proxy.getAccountInfo(new PublicKey(m.fast)); const nMk = Number(fastInfo.data.readBigUInt64LE(48));
const slabs = [...Array(nMk)].map((_, i) => new PublicKey(fastInfo.data.subarray(80 + i * 112, 112 + i * 112)));
for (let i = 0; i < N; i++) {
  const data = Buffer.concat([Buffer.from([66, 0, 0, slabs.length]), u64(90000), u64(1 + i)]);
  const ix = new TransactionInstruction({ programId: PID, data, keys: [
    { pubkey: sess.publicKey, isSigner: true, isWritable: false }, { pubkey: user, isSigner: false, isWritable: true }, { pubkey: new PublicKey(m.market), isSigner: false, isWritable: false },
    { pubkey: new PublicKey(m.fast), isSigner: false, isWritable: true }, ...slabs.map((s) => ({ pubkey: s, isSigner: false, isWritable: false })), { pubkey: rec, isSigner: false, isWritable: false }] });
  tx = await build(sess.publicKey, [ix], 60_000); tx.sign(sess);
  if (i === 0) { const sim = await proxy.simulateTransaction(tx); console.log("simulate via /api/rpc:", JSON.stringify(sim.value.err), (sim.value.logs || []).slice(-2).join(" | ")); }
  await send(tx, `take_fast #${i + 1} (session key)`);
}
console.log("stats", JSON.stringify(await fetch(BASE + "/api/send/stats").then((x) => x.json())));
