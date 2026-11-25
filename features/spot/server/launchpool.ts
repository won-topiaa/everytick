// Resolve launch curves absent from the pool directory and verify their current on-chain state.
import { PublicKey } from "@solana/web3.js";
import { rpc, ANY_TX_VERSION } from "@/lib/server/rpc";
import { LAUNCHLAB, decodePool, poolFromInit, poolOf } from "../model/launchlab.ts";
import { STONK_PLATFORM } from "../model/tokenpads.ts";
import { launchPoolHint, rememberLaunchPool } from "./tokens";
import type { CurvePool } from "../../asset/model/pools.ts";

const DBC = "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN";
type Account = { owner: string; data: [string, string] };
async function account(address: string) {
  return (await rpc<{ value: Account | null }>("getAccountInfo", [address, { encoding: "base64", commitment: "confirmed" }], 2500)).value;
}
type Ix = { programId: string; accounts?: string[] };
type Transaction = { transaction: { message: { instructions: Ix[] } }; meta: { err: unknown; innerInstructions?: { instructions: Ix[] }[] } };

// Old registry records predate stored curve addresses. A recent mint's creation transaction identifies
// the pool even when the quote is an uncommon token and no directory has listed it yet.
async function recentRayPool(mint: string) {
  const signatures = await rpc<{ signature: string; err: unknown }[]>("getSignaturesForAddress", [mint, { limit: 16, commitment: "confirmed" }], 2200);
  // A mint account can be allocated in a separate transaction before the launch.
  const candidates = (signatures.length < 16 ? signatures.reverse() : signatures).filter(s => !s.err).slice(0, 3);
  const transactions = await Promise.all(candidates.map(s => rpc<Transaction | null>("getTransaction", [s.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: ANY_TX_VERSION, commitment: "confirmed" }], 2500).catch(() => null)));
  for (const tx of transactions) {
    if (!tx?.meta || tx.meta.err) continue;
    for (const ix of [...tx.transaction.message.instructions, ...(tx.meta.innerInstructions ?? []).flatMap(g => g.instructions)]) {
      if (ix.programId !== LAUNCHLAB || !ix.accounts) continue;
      const pair = poolFromInit(ix.accounts, mint);
      if (pair) return pair.pool;
      // LaunchLab swaps name their pool, base mint, and quote at positions 4, 9, and 10.
      if (ix.accounts[9] === mint && ix.accounts[10] && poolOf(mint, ix.accounts[10]) === ix.accounts[4]) return ix.accounts[4];
    }
  }
  return null;
}
export async function verifiedCurve(mint: string, hint: NonNullable<ReturnType<typeof launchPoolHint>>): Promise<CurvePool | null> {
  let id = hint.pool;
  if (hint.ray) {
    id ??= await recentRayPool(mint);
    if (!id) return null;
    const acc = await account(id);
    if (acc?.owner !== LAUNCHLAB) return null;
    const data = Buffer.from(acc.data[0], "base64");
    if (data.subarray(0, 8).toString("hex") !== "f7ede3f5d7c3de46") return null;
    const pool = decodePool(data);
    if (!pool || pool.base !== mint || pool.status !== 0) return null;
    rememberLaunchPool(mint, id);
    return { id, dex: "Raydium", kind: "LaunchLab", quoteMint: pool.quote, launchpad: pool.platform === STONK_PLATFORM ? "stonkfun" : hint.launchpad };
  }
  if (!hint.dbc || !hint.config) return null;
  const config = await account(hint.config);
  if (config?.owner !== DBC) return null;
  const data = Buffer.from(config.data[0], "base64");
  if (data.length < 40 || data.subarray(0, 8).toString("hex") !== "1a6c0e7b74e6812b") return null;
  const quote = new PublicKey(data.subarray(8, 40)), base = new PublicKey(mint);
  const seeds = [quote.toBuffer(), base.toBuffer()].sort(Buffer.compare).reverse();
  id = PublicKey.findProgramAddressSync([Buffer.from("pool"), new PublicKey(hint.config).toBuffer(), ...seeds], new PublicKey(DBC))[0].toBase58();
  const acc = await account(id);
  if (acc?.owner !== DBC) return null;
  const pool = Buffer.from(acc.data[0], "base64");
  if (pool.length <= 305 || pool.subarray(0, 8).toString("hex") !== "d5e005d16245775c" || pool[305] !== 0
    || !pool.subarray(72, 104).equals(new PublicKey(hint.config).toBuffer()) || !pool.subarray(136, 168).equals(base.toBuffer())) return null;
  return { id, dex: "Meteora", kind: "DBC", launchpad: hint.launchpad, quoteMint: quote.toBase58() };
}
