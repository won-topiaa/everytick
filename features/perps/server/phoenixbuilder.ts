/**
 * Everytick's builder fee on Phoenix, the treasury's side.
 *
 * Phoenix ("Flight") pays the interface that sends an order a fee on it, at a rate the interface registers on
 * chain, into the interface's own Phoenix trader account. Until 18 Nov 2026 no builder was registered and the order
 * service named none (EVERYTICK_BUILDER_PUBKEY was never set on either server): no fee was collected on any Phoenix
 * order, while the ticket said 0.02% (claude/phoenix-builder-fee-not-collected-2026-11-18.md).
 *
 * What registering takes, checked on mainnet on 18 Nov 2026 by building the instruction with the venue's SDK and
 * simulating it unsigned: one signature, the builder's own. The instruction's only signer is the builder; a wallet
 * that already had a Phoenix trader account passed ("Phoenix Flight: Register Builder", success, 22,774 compute
 * units). Phoenix's own approval is not asked for. The builder needs a Phoenix trader account first (the fees are
 * paid into it) and a little SOL for two small accounts.
 *
 * The order matters: register first, then tell the servers (EVERYTICK_BUILDER_PUBKEY) at a release. An order that
 * names a builder who is not registered may be refused.
 */
import "server-only";
import { PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction, ComputeBudgetProgram } from "@solana/web3.js";
import { flight, getPhoenixTraderSubaccountAddress } from "@ellipsis-labs/rise";
import { getMultiple, rpc } from "../../../lib/server/rpc";
import { builderWallet } from "./venuetrade/gmxbuilder";
import { builderPubkey } from "./builder";

/** what everytick charges on a Phoenix order, in hundredths of a percent: 2 = 0.02% (Phoenix caps a builder at 10) */
export const PHOENIX_BUILDER_BPS = Math.max(0, Math.min(10, Number(process.env.EVERYTICK_FEE_BPS || 2) || 2));

export interface PhoenixBuilderStatus {
  /** the wallet that is, or is to be, the builder: the treasury */
  builder: string | null;
  /** SOL in it, for the two accounts registering creates */
  sol: number | null;
  /** it has a Phoenix trader account (fees are paid into it) */
  traderExists: boolean;
  /** dollars sitting in that trader account: fees collected and not yet withdrawn, with anything deposited */
  collectedUsd: number | null;
  /** registered on chain, and at what rate */
  registered: boolean; active: boolean; feeBps: number | null; targetBps: number;
  /** the servers name it on orders (EVERYTICK_BUILDER_PUBKEY is this wallet) */
  named: boolean;
}

export async function phoenixBuilderStatus(): Promise<PhoenixBuilderStatus> {
  const builder = builderPubkey() || builderWallet();
  const none: PhoenixBuilderStatus = { builder: builder || null, sol: null, traderExists: false, collectedUsd: null, registered: false, active: false, feeBps: null, targetBps: PHOENIX_BUILDER_BPS, named: false };
  if (!builder) return none;
  const [state, trader] = await Promise.all([flight.getFlightBuilderStateAddress(builder as never).then(String), getPhoenixTraderSubaccountAddress({ authority: builder as never, traderPdaIndex: 0, subaccountIndex: 0 }).then(String)]);
  const [{ data }, bal] = await Promise.all([getMultiple([state, trader]), rpc<{ value: number }>("getBalance", [builder, { commitment: "confirmed" }], 6000).catch(() => null)]);
  let registered = false, active = false, feeBps: number | null = null;
  if (data[0]) { try { const s = flight.decodeBuilderState(new Uint8Array(data[0])); registered = true; active = !!s.isActive; feeBps = Number(s.feeBps); } catch { /* not a builder account */ } }
  let collectedUsd: number | null = null;
  if (data[1]) { try { const { decodeTrader } = await import("@ellipsis-labs/rise"); collectedUsd = Number((decodeTrader(new Uint8Array(data[1])) as { state?: { quoteLotCollateral?: unknown } }).state?.quoteLotCollateral ?? 0) / 1e6; } catch { /* unread */ } }
  return { builder, sol: bal ? bal.value / 1e9 : null, traderExists: !!data[1], collectedUsd, registered, active, feeBps, targetBps: PHOENIX_BUILDER_BPS, named: builderPubkey() === builder };
}

/**
 * The unsigned transaction that registers the treasury as a builder at the target rate, or moves its rate there.
 * Refused for any wallet but the treasury; simulated before it is handed over, so what the wallet is asked to sign
 * is known to pass. Null when there is nothing to do.
 */
export async function phoenixBuilderTx(wallet: string): Promise<{ tx: string; step: string } | null> {
  const st = await phoenixBuilderStatus();
  if (!st.builder || wallet !== st.builder) throw new Error("Only the treasury wallet can set this up.");
  if (!st.traderExists) throw new Error("Open a Phoenix account with this wallet first: the fee is paid into it.");
  if (st.registered && st.active && st.feeBps === st.targetBps) return null;
  const built = st.registered
    ? await flight.buildUpdateFeeIx({ traderAuthority: wallet as never, feeBps: BigInt(st.targetBps) })
    : await flight.buildRegisterBuilderIx({ traderAuthority: wallet as never, traderPdaIndex: 0, traderSubaccountIndex: 0, feeBps: BigInt(st.targetBps) });
  const list = (Array.isArray(built) ? built : [built]) as unknown as { programAddress: unknown; accounts: { address: unknown; role: number }[]; data: Uint8Array }[];
  // the SDK's account roles: 0 read, 1 write, 2 sign, 3 sign and write
  const ixs = list.map((one) => new TransactionInstruction({ programId: new PublicKey(String(one.programAddress)), data: Buffer.from(one.data), keys: one.accounts.map((a) => ({ pubkey: new PublicKey(String(a.address)), isSigner: a.role >= 2, isWritable: a.role === 1 || a.role === 3 })) }));
  // nothing but the treasury may be asked to sign what this hands over
  if (ixs.some((ix) => ix.keys.some((k) => k.isSigner && k.pubkey.toBase58() !== wallet))) throw new Error("The registration asks for another signature; it was not prepared.");
  const { value } = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 6000);
  const msg = new TransactionMessage({ payerKey: new PublicKey(wallet), recentBlockhash: value.blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 120_000 }), ...ixs] }).compileToV0Message();
  const b64 = Buffer.from(new VersionedTransaction(msg).serialize()).toString("base64");
  const sim = await rpc<{ value: { err: unknown; logs: string[] | null } }>("simulateTransaction", [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }], 10_000);
  if (sim.value.err) {
    const line = (sim.value.logs || []).reverse().find((l) => /Error|insufficient|failed/i.test(l));
    throw new Error("Phoenix would refuse it: " + (line ? line.replace(/^Program log:\s*/, "") : JSON.stringify(sim.value.err)));
  }
  return { tx: b64, step: st.registered ? "Set the builder fee to " + (st.targetBps / 100).toFixed(2) + "%" : "Register as a Phoenix builder at " + (st.targetBps / 100).toFixed(2) + "%" };
}
