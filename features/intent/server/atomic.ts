/**
 * Atomic execution, server side (the model is features/intent/model/atomic.ts).
 *
 * Every builder we have already returns a finished transaction that it has checked and simulated: Hylo, the Kamino
 * combo, a Jupiter swap, Jupiter Perps, GMX, Phoenix. `legFromTx` reads such a transaction back into its
 * instructions, so any of them is a leg without being rewritten, and `buildAtomic` packs legs into one transaction
 * or one bundle. Legs built this way are each funded from what the wallet holds now (each builder checked that on
 * its own); the planner keeps their total within the wallet.
 *
 * Bundles go to Jito's block engine (Frankfurt, where the primary server is, then the global address). A signed
 * bundle is sent as it is; what the wallet signed is never changed.
 */
import "server-only";
import { AddressLookupTableAccount, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { Buffer } from "buffer";
import type { PlainIx } from "@/features/earn/model/combo";
import { confirmedBundle, type BundleReceipt, legUnits, pack, Refusal, tipFor, type Leg, type Packed } from "../model/atomic";
import { lookupTables } from "@/features/spot/server/swap";
import { rpc } from "@/lib/server/rpc";
import { JITO_TIP_ACCOUNTS } from "@/features/perps/server/tips";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** A finished transaction (base64, unsigned or signed by nobody but the wallet) read back into a leg. */
export async function legFromTx(b64: string, wallet: string, meta: Omit<Leg, "ixs" | "tables" | "units"> & { units?: number }): Promise<Leg> {
  let tx: VersionedTransaction;
  try { tx = VersionedTransaction.deserialize(Buffer.from(b64, "base64")); } catch { throw new Refusal(`"${meta.what}" was not a transaction that could be read.`); }
  const msg = tx.message, keys = msg.staticAccountKeys.map((k) => k.toBase58());
  if (keys[0] !== wallet) throw new Refusal(`"${meta.what}" is not paid by this wallet.`);
  if (msg.header.numRequiredSignatures !== 1) throw new Refusal(`"${meta.what}" needs a signature besides this wallet's, so it cannot be combined.`);
  const tables = msg.addressTableLookups.map((l) => l.accountKey.toBase58());
  const accounts = await lookupTables(tables);
  if (accounts.length !== tables.length) throw new Refusal(`The lookup tables of "${meta.what}" could not be read.`);
  const plain = TransactionMessage.decompile(msg, { addressLookupTableAccounts: accounts });
  const ixs: PlainIx[] = plain.instructions.map((i) => ({ programId: i.programId.toBase58(), accounts: i.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: k.isSigner, isWritable: k.isWritable })), data: Buffer.from(i.data).toString("base64") }));
  return { ...meta, ixs, tables, units: meta.units ?? legUnits(ixs) };
}

const toIx = (i: PlainIx) => ({ programId: new PublicKey(i.programId), keys: i.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })), data: Buffer.from(i.data, "base64") });
// a placeholder blockhash for measuring: the size of a message does not depend on which hash it carries
const SIZE_HASH = "11111111111111111111111111111111";
function compile(wallet: string, ixs: PlainIx[], tables: AddressLookupTableAccount[], blockhash: string): Uint8Array {
  return new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(wallet), recentBlockhash: blockhash, instructions: ixs.map(toIx) }).compileToV0Message(tables)).serialize();
}

/** The block engine's recent median landed tip, in lamports (null when it does not answer). */
async function recentTip(): Promise<number | null> {
  try {
    const r = await fetch("https://bundles.jito.wtf/api/v1/bundles/tip_floor", { signal: AbortSignal.timeout(2500) });
    const j = (await r.json()) as { landed_tips_50th_percentile?: number }[];
    const sol = Array.isArray(j) ? j[0]?.landed_tips_50th_percentile : null;
    return typeof sol === "number" ? Math.round(sol * 1e9) : null;
  } catch { return null; }
}

export interface Built { mode: Packed["mode"]; txs: { tx: string; legs: string[]; bytes: number }[]; tipLamports: number; checked: "simulated" | "first-simulated" }

/** Legs → one transaction or a bundle, compiled with a fresh blockhash, gated, and checked on chain where that is possible. */
export async function buildAtomic(wallet: string, legs: Leg[]): Promise<Built> {
  if (!ADDRESS.test(wallet)) throw new Refusal("Connect a wallet first.");
  if (!legs.length) throw new Refusal("There is nothing to do.");
  const addresses = [...new Set(legs.flatMap((l) => l.tables))];
  const [tables, tipNow] = await Promise.all([lookupTables(addresses), recentTip()]);
  const byKey = new Map(tables.map((t) => [t.key.toBase58(), t]));
  const measure = (ixs: PlainIx[], names: string[]) => {
    try { return compile(wallet, ixs, names.map((n) => byKey.get(n)).filter(Boolean) as AddressLookupTableAccount[], SIZE_HASH).length; } catch { return null; }
  };
  // a tip account reached through a lookup table does not count as a tip (Jito): use one no table of ours holds
  const inTables = new Set(tables.flatMap((t) => t.state.addresses.map((k) => k.toBase58())));
  const free = JITO_TIP_ACCOUNTS.filter((a) => !inTables.has(a));
  if (!free.length) throw new Refusal("No tip account could be used with these steps.");
  const tip = { to: free[Math.floor(Math.random() * free.length)], lamports: tipFor(tipNow) };
  const packed = pack(legs, wallet, measure, tip);
  const bh = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 8000).catch(() => null);
  if (!bh) throw new Refusal("The chain is not answering right now. Nothing was sent.");
  const txs = packed.txs.map((t) => ({ tx: Buffer.from(compile(wallet, t.ixs, t.tables.map((n) => byKey.get(n)).filter(Boolean) as AddressLookupTableAccount[], bh.value.blockhash)).toString("base64"), legs: t.legs, bytes: t.bytes }));
  // only the first can be checked alone: the ones after it spend what it leaves; the bundle itself is all or nothing
  const sim = await rpc<{ value: { err: unknown; logs: string[] | null } }>("simulateTransaction", [txs[0].tx, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }], 10_000).catch(() => null);
  if (!sim) throw new Refusal("The transaction could not be checked on chain right now. Nothing was sent.");
  if (sim.value.err) {
    const logs = (sim.value.logs || []).join("\n");
    if (/insufficient lamports|insufficient funds/i.test(logs)) throw new Refusal("The wallet does not hold enough for this and its network fee.");
    const line = [...(sim.value.logs || [])].reverse().find((l) => /Error Message:/.test(l));
    throw new Refusal(line ? "This would fail on chain: " + line.replace(/^.*Error Message:\s*/, "").slice(0, 160) : "This would fail on chain. Nothing was sent.");
  }
  return { mode: packed.mode, txs, tipLamports: packed.mode === "bundle" ? tip.lamports : 0, checked: packed.mode === "single" ? "simulated" : "first-simulated" };
}

const ENGINES = ["https://frankfurt.mainnet.block-engine.jito.wtf/api/v1/bundles", "https://mainnet.block-engine.jito.wtf/api/v1/bundles"];
async function engine<T>(method: string, params: unknown[]): Promise<T> {
  let last: Error = new Error("no block engine answered");
  for (const url of ENGINES) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(4000) });
      const j = (await r.json()) as { result?: T; error?: { message?: string } };
      if (j.error) throw new Error(j.error.message || "refused");
      if (r.ok && j.result !== undefined) return j.result;
      last = new Error("block engine " + r.status);
    } catch (e) { last = e as Error; }
  }
  throw last;
}

/** Send a signed bundle (base64 transactions, in order). Returns the bundle's id. */
export async function sendBundle(signed: string[]): Promise<string> {
  if (signed.length < 2 || signed.length > 5) throw new Refusal("A bundle carries two to five transactions.");
  for (const s of signed) { try { VersionedTransaction.deserialize(Buffer.from(s, "base64")); } catch { throw new Refusal("A transaction in the bundle could not be read."); } }
  return engine<string>("sendBundle", [signed, { encoding: "base64" }]);
}

/** Where a bundle is: "landed" (with the slot), "failed", "pending" or "unknown". */
export async function bundleStatus(id: string): Promise<{ state: "landed" | "failed" | "pending" | "unknown"; slot?: number; signatures?: string[] }> {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Refusal("That is not a bundle id.");
  const landed = await engine<{ value: BundleReceipt[] }>("getBundleStatuses", [[id]]).catch(() => null);
  const hit = landed?.value?.find((v) => v.bundle_id === id);
  if (hit && confirmedBundle(hit, id)) return { state: "landed", slot: hit.slot, signatures: hit.transactions };
  const flight = await engine<{ value: { bundle_id: string; status: string; landed_slot: number | null }[] }>("getInflightBundleStatuses", [[id]]).catch(() => null);
  const f = flight?.value?.find((v) => v.bundle_id === id);
  if (!f || f.bundle_id !== id) return { state: "unknown" };
  return f.status === "Failed" ? { state: "failed" } : f.status === "Invalid" ? { state: "unknown" } : { state: "pending" };
}
