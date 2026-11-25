// Shared (browser + server) chain helpers on top of the copied SDK: deployment config, extra decoders, and the
// instructions the SDK does not cover (set_delegate 42, vault_deposit 53, vault_withdraw 54).
import { Buffer } from "buffer";
import { PublicKey, SystemProgram, TransactionInstruction, AccountMeta } from "@solana/web3.js";
import dep from "../../../lib/deployment.json";
import { TOKEN_PROGRAM, IX } from "./everytick-sdk";

export const DEPLOYMENT = dep;
export const PROGRAM_ID = new PublicKey(dep.program);
export const MINT = new PublicKey(dep.mint);
export const TOKEN_VAULT = new PublicKey(dep.tokenVault);
export const VAULT_PDA = new PublicKey(dep.vaultPda);
export const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const COLLATERAL_DECIMALS = 6;
export const USER_SIZE = 2048;
export const DELEGATE_SIZE = 88;
export const VAULT_SIZE = 1200;
export const VDEP_SIZE = 96;
export const VAULT_VIRTUAL = 1_000_000;
export const SLOT_SECONDS = 0.4;
export const TAKER_FEE_BPS = 5;
export const IX_SET_DELEGATE = 42;

/** Seeds for accounts this UI creates with createAccountWithSeed, so they can be found again without a lookup. */
export const SEED_USER = "everytick-user-0";
export const SEED_DELEGATE = "everytick-session-0";
export const seedVdep = (vault: PublicKey) => "et-vdep-" + vault.toBase58().slice(0, 16);

/** Static description of a market as served by /api/markets. Prices on the wire are in price units; x tickUsd = USD. */
export interface MarketCfg {
  symbol: string; ticker: string; base: string; ref: string; tab: string; idx: number;
  market: string; fast: string; insurance: string; agg: string;
  slabs: string[]; tickUsd: number; dp: number; lotBase: number; maxLeverage: number;
  imrBps: number; mmrBps: number; live: boolean;
}

const k = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
const zero = (b: Buffer, o: number) => b.subarray(o, o + 32).every((x) => x === 0);

export function decodeMarketFull(b: Buffer) {
  const n = (o: number) => Number(b.readBigInt64LE(o));
  return {
    vault: k(b, 72).toBase58(), insurance: k(b, 104).toBase58(),
    imrBps: n(216), mmrBps: n(224), maxStaleSlots: n(232), maxAgeSecs: n(248), expo: n(256), pxMul: n(264), pxDiv: n(272),
    oraclePx: n(280), oracleConf: n(288), oracleSlot: n(296), fundingIndex: n(304), fundingRate: n(312), oiLong: n(328),
    paused: n(352), oracleTs: n(376), markPx: n(560) || n(280), session: b.length >= 784 ? n(776) : 0,
  };
}
export type MarketState = ReturnType<typeof decodeMarketFull>;
/** USD value of one price unit: oracle_px = feed * px_mul / px_div with feed in 10^expo USD. */
export const tickUsdOf = (m: { expo: number; pxMul: number; pxDiv: number }) => (m.pxDiv / (m.pxMul || 1)) * Math.pow(10, m.expo);

export interface UserPos { market: string; base: number; fundingSnap: number; bidOpen: number; askOpen: number; nOrders: number; cost: number; isoMargin: number; flags: number }
export function decodeUserFull(b: Buffer) {
  const positions: UserPos[] = [];
  for (let i = 0; i < 16; i++) {
    const o = 96 + i * 96; if (zero(b, o)) break;
    positions.push({ market: k(b, o).toBase58(), base: Number(b.readBigInt64LE(o + 32)), fundingSnap: Number(b.readBigInt64LE(o + 40)),
      bidOpen: Number(b.readBigUInt64LE(o + 48)), askOpen: Number(b.readBigUInt64LE(o + 56)), nOrders: Number(b.readBigUInt64LE(o + 64)),
      cost: Number(b.readBigInt64LE(o + 72)), isoMargin: Number(b.readBigInt64LE(o + 80)), flags: Number(b.readBigUInt64LE(o + 88)) });
  }
  return { authority: k(b, 8).toBase58(), cash: Number(b.readBigInt64LE(40)), tier: Number(b.readBigUInt64LE(48)), homeVault: k(b, 64).toBase58(), positions };
}
export type UserState = ReturnType<typeof decodeUserFull>;

export function decodeDelegate(b: Buffer) {
  return { disc: b.readBigUInt64LE(0), user: k(b, 8).toBase58(), delegate: k(b, 40).toBase58(), expirySlot: Number(b.readBigUInt64LE(72)), maxQty: Number(b.readBigUInt64LE(80)) };
}
// Vault field offsets (state.rs): disc 0, admin 8, token_vault 40, shares 72, nav 80, peak_nav 88, nav_slot 96, lockup 104,
// day_cap 112, perf 120, dd 128, halted 136, day_start 144, day_out 152, active 160, n_subs 168, subs 176..1200.
export function decodeVaultAccount(b: Buffer) {
  const n = (o: number) => Number(b.readBigInt64LE(o));
  const nSubs = n(168); const subs: string[] = [];
  for (let i = 0; i < Math.min(nSubs, 32); i++) subs.push(k(b, 176 + 32 * i).toBase58());
  const active = b.readBigUInt64LE(160);
  return { admin: k(b, 8).toBase58(), tokenVault: k(b, 40).toBase58(), shares: n(72), nav: n(80), peakNav: n(88), navSlot: n(96),
    lockupSlots: n(104), dayCapBps: n(112), perfBps: n(120), ddBps: n(128), halted: n(136), nSubs, subs,
    activeSubs: subs.filter((_, i) => ((active >> BigInt(i)) & 1n) === 1n) };
}
export type VaultState = ReturnType<typeof decodeVaultAccount>;
export function decodeVaultDeposit(b: Buffer) {
  return { vault: k(b, 8).toBase58(), owner: k(b, 40).toBase58(), shares: Number(b.readBigUInt64LE(72)), unlockSlot: Number(b.readBigUInt64LE(80)), basis: Number(b.readBigInt64LE(88)) };
}

const w = (x: PublicKey): AccountMeta => ({ pubkey: x, isSigner: false, isWritable: true });
const r = (x: PublicKey): AccountMeta => ({ pubkey: x, isSigner: false, isWritable: false });
const s = (x: PublicKey, writable = false): AccountMeta => ({ pubkey: x, isSigner: true, isWritable: writable });
const u64 = (v: bigint | number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };

/** set_delegate (42): accs authority(s), user(r), record(w, program-owned 88 B). data tag, delegate[32], expiry_slot, max_qty. */
export function setDelegateIx(authority: PublicKey, user: PublicKey, record: PublicKey, delegate: PublicKey, expirySlot: bigint | number, maxQty: bigint | number) {
  const d = Buffer.alloc(49); d[0] = IX_SET_DELEGATE; delegate.toBuffer().copy(d, 1); d.writeBigUInt64LE(BigInt(expirySlot), 33); d.writeBigUInt64LE(BigInt(maxQty), 41);
  return new TransactionInstruction({ programId: PROGRAM_ID, keys: [s(authority), r(user), w(record)], data: d });
}
/** vault_deposit (53): owner(s), vault(w), depositor(w), subs[0](w), market(r), token vault(w), src(w), token program, [active subs(w), markets(r)] */
export function vaultDepositIx(owner: PublicKey, vault: PublicKey, depositor: PublicKey, sub0: PublicKey, market: PublicKey, src: PublicKey,
  amount: bigint | number, extraSubs: PublicKey[], extraMarkets: PublicKey[]) {
  return new TransactionInstruction({ programId: PROGRAM_ID, data: Buffer.concat([Buffer.from([IX.VAULT_DEPOSIT]), u64(amount)]),
    keys: [s(owner, true), w(vault), w(depositor), w(sub0), r(market), w(TOKEN_VAULT), w(src), r(TOKEN_PROGRAM), ...extraSubs.map(w), ...extraMarkets.map(r)] });
}
/** vault_withdraw (54): owner(s), vault(w), depositor(w), subs[0](w), market(r), token vault(w), dst(w), token program, vault pda, [active subs(w), markets(r)] */
export function vaultWithdrawIx(owner: PublicKey, vault: PublicKey, depositor: PublicKey, sub0: PublicKey, market: PublicKey, dst: PublicKey,
  shares: bigint | number, extraSubs: PublicKey[], extraMarkets: PublicKey[]) {
  return new TransactionInstruction({ programId: PROGRAM_ID, data: Buffer.concat([Buffer.from([IX.VAULT_WITHDRAW]), u64(shares)]),
    keys: [s(owner, true), w(vault), w(depositor), w(sub0), r(market), w(TOKEN_VAULT), w(dst), r(TOKEN_PROGRAM), r(VAULT_PDA), ...extraSubs.map(w), ...extraMarkets.map(r)] });
}
export function ataOf(owner: PublicKey, mint = MINT) {
  return PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), mint.toBuffer()], ATA_PROGRAM)[0];
}
export async function seeded(base: PublicKey, seed: string) { return PublicKey.createWithSeed(base, seed, PROGRAM_ID); }
export function createSeeded(payer: PublicKey, base: PublicKey, seed: string, newKey: PublicKey, space: number, lamports: number) {
  return SystemProgram.createAccountWithSeed({ fromPubkey: payer, basePubkey: base, seed, newAccountPubkey: newKey, lamports, space, programId: PROGRAM_ID });
}

// ---------- events ----------
export interface RawFill { kind: "fast" | "batch" | "book"; takerBid: boolean; taker?: string; fastBook?: string; px: number; qty: number; makerIdx?: number; maker?: string }
/** Parse "Program data:" lines of one transaction (EVENTS_FILL 1, EVENTS_FAST_FILL 6, EVENTS_FAST_BATCH 7). */
export function parseFillEvents(logs: string[]): RawFill[] {
  const out: RawFill[] = [];
  for (const line of logs) {
    const mm = /^Program data: (.*)$/.exec(line); if (!mm) continue;
    let e: Buffer; try { e = Buffer.concat(mm[1].trim().split(/\s+/).map((x) => Buffer.from(x, "base64"))); } catch { continue; }
    if (e.length < 35) continue;
    const tag = e[0], n = e[34];
    if (tag === 6 || tag === 7) {
      const who = new PublicKey(e.subarray(2, 34)).toBase58();
      for (let i = 0; i < n; i++) {
        const o = 35 + 16 * i; if (o + 16 > e.length) break;
        const px = e.readUInt32LE(o), qty = e.readUInt32LE(o + 4), id = e.readBigUInt64LE(o + 8);
        const makerIdx = Number((id >> 32n) & 0x7fn);
        if (tag === 6) out.push({ kind: "fast", takerBid: e[1] === 0, taker: who, px, qty, makerIdx });
        else out.push({ kind: "batch", takerBid: ((id >> 39n) & 1n) === 0n, fastBook: who, px, qty, makerIdx });
      }
    } else if (tag === 1) {
      const taker = new PublicKey(e.subarray(2, 34)).toBase58();
      for (let i = 0; i < n; i++) {
        const o = 35 + 56 * i; if (o + 56 > e.length) break;
        out.push({ kind: "book", takerBid: e[1] === 0, taker, maker: new PublicKey(e.subarray(o, o + 32)).toBase58(),
          px: Number(e.readBigUInt64LE(o + 32)), qty: Number(e.readBigUInt64LE(o + 40)) });
      }
    }
  }
  return out;
}
