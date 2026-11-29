/**
 * Sponsored Margin account activation, paid back from the trader's first deposit.
 *
 * Phoenix's RegisterTrader only needs the transaction fee payer and Phoenix's own onboarder to sign: the trader's
 * wallet does not sign it at all when another key pays. So the relay's sponsor key pays the account rent (~0.028 SOL)
 * and the wallet never sees the registration (no wallet can rewrite it, as Phantom did by adding Lighthouse guards that
 * Phoenix then refused). The trader pays the same amount back, in USDC at the SOL price of that moment, inside their
 * next deposit transaction: one instruction more in a transaction they sign anyway.
 *
 * Pure helpers and the ledger live here so relay/rules.test.mjs can check them without a network.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";

export const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ATA_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
/** the most one activation may cost the sponsor, fee included: a registration that would cost more is not sponsored */
export const RENT_SPONSOR_MAX_LAMPORTS = 40_000_000;

/** The associated token account of `owner` for `mint`. */
export function ataOf(owner, mint = USDC_MINT) {
  return PublicKey.findProgramAddressSync(
    [new PublicKey(owner).toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), new PublicKey(mint).toBuffer()],
    ATA_PROGRAM_ID,
  )[0];
}

/** SPL TransferChecked of `atoms` USDC from `fromOwner`'s token account to `toOwner`'s; `fromOwner` signs. */
export function usdcTransferIx(fromOwner, toOwner, atoms) {
  const amount = BigInt(atoms);
  if (amount <= 0n) throw new Error("Nothing to transfer.");
  const data = Buffer.alloc(10);
  data[0] = 12;
  data.writeBigUInt64LE(amount, 1);
  data[9] = 6;
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: ataOf(fromOwner), isSigner: false, isWritable: true },
      { pubkey: USDC_MINT, isSigner: false, isWritable: false },
      { pubkey: ataOf(toOwner), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(fromOwner), isSigner: true, isWritable: false },
    ],
    data,
  });
}

/** Create `owner`'s USDC token account if it is not there yet, paid by `payer`. */
export function createAtaIdempotentIx(payer, owner, mint = USDC_MINT) {
  return new TransactionInstruction({
    programId: ATA_PROGRAM_ID,
    keys: [
      { pubkey: new PublicKey(payer), isSigner: true, isWritable: true },
      { pubkey: ataOf(owner, mint), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(owner), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(mint), isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

/** USDC atoms that pay back `lamports` at `solUsd`, rounded up to the cent; 0 when either is unknown. */
export function repayAtoms(lamports, solUsd) {
  if (!(Number(lamports) > 0) || !(Number(solUsd) > 0)) return 0;
  const usd = (Number(lamports) / 1e9) * Number(solUsd);
  return Math.ceil(usd * 100 - 1e-9) * 10_000;
}

/**
 * How a deposit and the repayment fit the wallet: the deposit is trimmed so both fit, or refused when what is left
 * would be under a dollar. Amounts in USDC atoms.
 */
export function fitDepositWithRepay(requestedAtoms, repay, walletAtoms) {
  const want = BigInt(requestedAtoms);
  const owe = BigInt(repay);
  const have = BigInt(walletAtoms);
  if (owe <= 0n) return { ok: true, depositAtoms: want, trimmed: false };
  if (want + owe <= have) return { ok: true, depositAtoms: want, trimmed: false };
  const left = have - owe;
  if (left < 1_000_000n) return { ok: false };
  return { ok: true, depositAtoms: left, trimmed: true };
}

/**
 * Which wallets were activated on the sponsor's SOL and what each owes, kept in a JSON file so a restart or a release
 * never forgets a debt or sponsors a wallet twice. A file that cannot be written leaves the ledger in memory.
 */
export function createRentLedger(file, now = () => Date.now()) {
  let state = { wallets: {}, days: {} };
  try {
    const j = JSON.parse(readFileSync(file, "utf8"));
    if (j && typeof j.wallets === "object" && j.wallets) state = { wallets: j.wallets, days: j.days && typeof j.days === "object" ? j.days : {} };
  } catch { /* a first run, or an unreadable file: start empty */ }
  const save = () => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = file + ".tmp";
      writeFileSync(tmp, JSON.stringify(state));
      renameSync(tmp, file);
    } catch (e) {
      console.warn("[rent] ledger not saved: " + String(e?.message || e));
    }
  };
  const dayKey = (t = now()) => String(Math.floor(t / 86_400_000));
  return {
    get: (wallet) => state.wallets[wallet] || null,
    sponsoredToday: () => state.days[dayKey()] || 0,
    canSponsor: (wallet, dailyCap) => !state.wallets[wallet] && (state.days[dayKey()] || 0) < dailyCap,
    recordSponsored(wallet, lamports, atoms, sig) {
      state.wallets[wallet] = { lamports, atoms, sig: sig || null, at: now(), builtAt: null, paidAt: null, paySig: null };
      const k = dayKey();
      state.days[k] = (state.days[k] || 0) + 1;
      for (const d of Object.keys(state.days)) if (Number(d) < Number(k) - 7) delete state.days[d];
      save();
    },
    /** USDC atoms still owed, 0 when nothing is */
    owedAtoms(wallet) {
      const e = state.wallets[wallet];
      return e && !e.paidAt ? Number(e.atoms) || 0 : 0;
    },
    markBuilt(wallet) {
      const e = state.wallets[wallet];
      if (e && !e.paidAt) { e.builtAt = now(); save(); }
    },
    markPaid(wallet, sig) {
      const e = state.wallets[wallet];
      if (e && !e.paidAt) { e.paidAt = now(); e.paySig = sig || null; save(); }
    },
  };
}
