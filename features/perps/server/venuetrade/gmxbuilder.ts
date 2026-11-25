/**
 * Our side of GMX-Solana's builder fee (features/perps/model/venuetrade.ts explains the mechanism).
 *
 * The builder is the treasury wallet: the fee is ours, so it is paid to the same wallet our other fees go to. That
 * wallet is the owner's own and its key is never on a server, so the two things only the builder can do are built
 * here as unsigned transactions for the owner to sign in their wallet:
 *   setup  — create the GMX user account, advertise the rate (VENUE_FEE_BPS, one rate for a perp order on every
 *            venue), create the claim vaults for USDC and wrapped SOL (an order whose output token has no vault
 *            fails, so they are made before the rate is used);
 *   claim  — sweep a claim vault into the treasury's own token account.
 * Everything else (the order's checkpoint) is in the trader's own order transaction.
 */
import "server-only";
import { PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction, ComputeBudgetProgram } from "@solana/web3.js";
import { getMultiple, rpc } from "../../../../lib/server/rpc";
import { gmxSdk, withNode } from "./gmxsdk";
import { VENUE_FEE_BPS } from "./fee";
import { GMX_PREPARE_USER, bpsOfGmxFactor, gmxFactorOfBps, readGmxBuilderFactor } from "../../model/venuetrade";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", WSOL = "So11111111111111111111111111111111111111112";
export const BUILDER_MINTS = [{ mint: USDC, symbol: "USDC", decimals: 6 }, { mint: WSOL, symbol: "SOL", decimals: 9 }];
const ATA = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"), TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The builder: GMX_BUILDER_PUBKEY, else the treasury. */
export function builderWallet(): string | null {
  const w = (process.env.GMX_BUILDER_PUBKEY || process.env.EVERYTICK_BUILDER_PUBKEY || process.env.SWAP_TREASURY_PUBKEY || "").trim();
  return ADDRESS.test(w) ? w : null;
}
/** The rate we advertise: the same as our fee on other venues. */
export const builderFactor = () => gmxFactorOfBps(VENUE_FEE_BPS);

async function program(): Promise<{ id: string; store: string }> {
  const sdk = await gmxSdk();
  const p = sdk.default_store_program() as unknown as { id: string; store: string };
  return { id: p.id, store: p.store };
}
export async function userOf(owner: string): Promise<string> {
  const { id, store } = await program();
  return PublicKey.findProgramAddressSync([Buffer.from("user"), new PublicKey(store).toBuffer(), new PublicKey(owner).toBuffer()], new PublicKey(id))[0].toBase58();
}
const ataOf = (owner: string, mint: string) => PublicKey.findProgramAddressSync([new PublicKey(owner).toBuffer(), TOKEN.toBuffer(), new PublicKey(mint).toBuffer()], ATA)[0].toBase58();
/** A claim vault: the token account of the builder's user account for that mint. */
export const vaultOf = (user: string, mint: string) => ataOf(user, mint);
const ataIx = (payer: string, owner: string, mint: string) => new TransactionInstruction({
  programId: ATA, data: Buffer.from([1]), // create idempotent
  keys: [
    { pubkey: new PublicKey(payer), isSigner: true, isWritable: true }, { pubkey: new PublicKey(ataOf(owner, mint)), isSigner: false, isWritable: true },
    { pubkey: new PublicKey(owner), isSigner: false, isWritable: false }, { pubkey: new PublicKey(mint), isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: TOKEN, isSigner: false, isWritable: false },
  ],
});
const tokenAmount = (d: Buffer | null) => (d && d.length >= 72 ? d.readBigUInt64LE(64) : null);

export interface BuilderStatus {
  builder: string | null; user: string | null; userExists: boolean;
  /** the rate advertised on chain, and the one we mean to advertise, in basis points */
  advertisedBps: number; targetBps: number; advertisedFactor: string;
  vaults: { symbol: string; mint: string; address: string; exists: boolean; amount: number }[];
  /** orders carry the fee only when this is true */
  live: boolean;
}

export async function builderStatus(): Promise<BuilderStatus> {
  const builder = builderWallet();
  const targetBps = VENUE_FEE_BPS;
  if (!builder) return { builder: null, user: null, userExists: false, advertisedBps: 0, targetBps, advertisedFactor: "0", vaults: [], live: false };
  const user = await userOf(builder);
  const vaults = BUILDER_MINTS.map((m) => ({ ...m, address: vaultOf(user, m.mint) }));
  const { data } = await getMultiple([user, ...vaults.map((v) => v.address)]);
  const factor = data[0] ? readGmxBuilderFactor(data[0]) : 0n;
  const rows = vaults.map((v, i) => { const a = tokenAmount(data[i + 1]); return { symbol: v.symbol, mint: v.mint, address: v.address, exists: a != null, amount: a != null ? Number(a) / 10 ** v.decimals : 0 }; });
  return { builder, user, userExists: !!data[0], advertisedBps: bpsOfGmxFactor(factor), targetBps, advertisedFactor: factor.toString(), vaults: rows, live: factor > 0n && rows.every((r) => r.exists) };
}

async function packFor(payer: string, ixs: TransactionInstruction[]): Promise<string> {
  const { value } = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 6000);
  const msg = new TransactionMessage({ payerKey: new PublicKey(payer), recentBlockhash: value.blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), ...ixs] }).compileToV0Message();
  const b64 = Buffer.from(new VersionedTransaction(msg).serialize()).toString("base64");
  const sim = await rpc<{ value: { err: unknown; logs: string[] | null } }>("simulateTransaction", [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }], 8000);
  if (sim.value.err) {
    const line = (sim.value.logs || []).reverse().find((l) => /Error Message:|insufficient/i.test(l));
    throw new Error("GMX would refuse it: " + (line ? line.replace(/^.*Error Message:\s*/, "") : JSON.stringify(sim.value.err)));
  }
  return b64;
}
/** Instructions out of a transaction group the SDK built, without its compute budget lines (we set our own). */
function ixsOf(group: { serialize(): number[][][] }): TransactionInstruction[] {
  return group.serialize().flat().flatMap((t) => TransactionMessage.decompile(VersionedTransaction.deserialize(Uint8Array.from(t)).message).instructions)
    .filter((i) => !i.programId.equals(ComputeBudgetProgram.programId));
}
const refuse = (wallet: string) => { const b = builderWallet(); if (!b) throw new Error("No builder wallet is set (SWAP_TREASURY_PUBKEY)."); if (wallet !== b) throw new Error("Only the treasury wallet can do this."); return b; };

/** The builder's setup as one transaction: what is missing of user account, rate, vaults. Null when nothing is. */
export async function setupTx(wallet: string): Promise<{ tx: string; steps: string[] } | null> {
  const builder = refuse(wallet);
  const st = await builderStatus();
  const { id, store } = await program();
  const ixs: TransactionInstruction[] = [], steps: string[] = [];
  if (!st.userExists) {
    ixs.push(new TransactionInstruction({ programId: new PublicKey(id), data: Buffer.from(GMX_PREPARE_USER, "hex"), keys: [
      { pubkey: new PublicKey(builder), isSigner: true, isWritable: true }, { pubkey: new PublicKey(store), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(st.user!), isSigner: false, isWritable: true }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ] }));
    steps.push("Open a GMX account for the treasury");
  }
  if (st.advertisedBps !== st.targetBps) {
    const sdk = await gmxSdk();
    const { value } = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 6000);
    ixs.push(...withNode(() => ixsOf(sdk.set_builder_fee_factor({ recent_blockhash: value.blockhash, payer: builder, factor: builderFactor() } as never))));
    steps.push("Advertise a " + (st.targetBps / 100).toFixed(2) + "% builder fee");
  }
  for (const v of st.vaults) if (!v.exists) { ixs.push(ataIx(builder, st.user!, v.mint)); steps.push("Create the " + v.symbol + " fee vault"); }
  if (!ixs.length) return null;
  return { tx: await packFor(builder, ixs), steps };
}

/** Sweep one claim vault into the treasury's own token account (created if missing). */
export async function claimTx(wallet: string, mint: string): Promise<{ tx: string; amount: number; symbol: string }> {
  const builder = refuse(wallet);
  const m = BUILDER_MINTS.find((x) => x.mint === mint);
  if (!m) throw new Error("Unknown fee token.");
  const st = await builderStatus();
  const v = st.vaults.find((x) => x.mint === mint);
  if (!v?.exists) throw new Error("There is no " + m.symbol + " fee vault yet.");
  if (!(v.amount > 0)) throw new Error("Nothing to claim in " + m.symbol + " yet.");
  const sdk = await gmxSdk();
  const { value } = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 6000);
  const dest = ataOf(builder, mint);
  const ixs = [ataIx(builder, builder, mint), ...withNode(() => ixsOf(sdk.claim_builder_fees({ recent_blockhash: value.blockhash, payer: builder, token_mint: mint, destination: dest } as never)))];
  return { tx: await packFor(builder, ixs), amount: v.amount, symbol: m.symbol };
}

/** For orders: the builder's user account and the rate it advertises, when the fee is live. Kept a minute. */
let kept: { at: number; v: { user: string; factor: bigint } | null } | null = null;
export async function liveBuilder(): Promise<{ user: string; factor: bigint } | null> {
  if (kept && Date.now() - kept.at < 60_000) return kept.v;
  try {
    const st = await builderStatus();
    // above 0.5% is a mistake in the account, not a fee; a rate other than ours is not ours to charge
    const v = st.live && st.user && st.advertisedBps === st.targetBps && st.advertisedBps <= 50 ? { user: st.user, factor: BigInt(st.advertisedFactor) } : null;
    kept = { at: Date.now(), v };
    return v;
  } catch { return kept?.v ?? null; }
}
