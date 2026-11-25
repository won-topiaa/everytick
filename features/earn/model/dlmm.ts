/**
 * Providing liquidity to a Meteora DLMM pool and taking it back, written against the pool program's published
 * interface (program LBUZKh…, its IDL) with no third-party code on the path that builds what a wallet signs.
 * This file holds everything that needs no network: reading the pool and position accounts, encoding the
 * instructions, choosing a price range, and the rules a built transaction must pass before a wallet sees it.
 * The encoders are pinned in the tests to real mainnet transactions, byte for byte.
 *
 * What is deliberately not done here (the server refuses these in a sentence rather than guessing):
 *  - pools whose token runs a transfer hook (extra accounts we do not derive);
 *  - price ranges outside the pool's ordinary bin map (bin-array index beyond ±512: needs an extension account);
 *  - positions wider than one position account opens with (70 price steps).
 *
 * How a pool prices: it is a row of "bins", each one price, a fixed step apart (binStep hundredths of a percent).
 * Only the active bin trades. A position spreads tokens over a run of bins; bins above the price hold the first
 * token (X), bins below hold the second (Y), and trading through a bin swaps one for the other and pays its
 * provider the fee. Outside its range a position earns nothing and sits entirely in one token.
 */
import { b58 } from "../../spot/model/tapeparse.ts";
import type { PlainIx } from "./combo.ts";

export const LB_PROGRAM = "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo";
export const SYSTEM = "11111111111111111111111111111111";
export const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const RENT = "SysvarRent111111111111111111111111111111111";
export const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
export const WSOL = "So11111111111111111111111111111111111111112";

/** bins per bin-array account, and the most one position account is opened with */
export const BIN_ARRAY_SIZE = 70;
export const MAX_WIDTH = 70;
/** the pool's own bin map covers bin-array indexes −512 … 511 */
export const BITMAP_REACH = 512;
/**
 * The sizes of the two accounts a deposit can create. What the chain asks to be set aside for each follows from
 * the size and is read from the chain when needed (it was lowered in 2026; figures in older code are too high).
 * A position's is returned when it is closed; a new bin array's is not.
 */
export const POSITION_BYTES = 8120;
export const BIN_ARRAY_BYTES = 56 + 70 * 144;

const DISC = {
  initPosition: [219, 192, 234, 71, 190, 191, 102, 80],
  initBinArray: [35, 86, 19, 185, 78, 212, 75, 211],
  addByStrategy: [3, 221, 149, 218, 111, 141, 118, 213],
  removeByRange: [204, 2, 195, 145, 53, 145, 145, 205],
  claimFee: [112, 191, 101, 171, 28, 144, 127, 187],
  closeIfEmpty: [59, 124, 212, 118, 91, 152, 110, 157],
  claimReward: [190, 3, 127, 119, 178, 87, 157, 183],
} as const;
const POOL_DISC = [33, 11, 49, 98, 181, 101, 177, 13];
const POSITION_DISC = [117, 176, 212, 199, 245, 180, 133, 182];
const BIN_ARRAY_DISC = [92, 142, 92, 220, 5, 148, 70, 181];
export const POOL_SIZE = 904;
export const POSITION_MIN_SIZE = POSITION_BYTES;

// ---------------------------------------------------------------------------------------------------------------
// reading accounts

const view = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const key = (d: Uint8Array, at: number) => b58(d.subarray(at, at + 32));
const starts = (d: Uint8Array, disc: readonly number[]) => d.length >= 8 && disc.every((b, i) => d[i] === b);
const u128 = (v: DataView, at: number) => v.getBigUint64(at, true) | (v.getBigUint64(at + 8, true) << 64n);

export interface PoolState {
  activeId: number; binStep: number;
  /** 0 = open; anything else and the pool is not taking deposits */
  status: number;
  /** 0 = permissionless; other kinds can restrict who may deposit */
  pairType: number;
  mintX: string; mintY: string; reserveX: string; reserveY: string;
  /** rewards the pool has been set up to pay, by their index (0 or 1): the token and the vault it is paid from */
  rewards: { index: number; mint: string; vault: string }[];
}
/** The pool account (904 bytes), or null if it is not one. */
export function readPool(d: Uint8Array): PoolState | null {
  if (d.length < POOL_SIZE || !starts(d, POOL_DISC)) return null;
  const v = view(d);
  const rewards = [0, 1].map((index) => ({ index, mint: key(d, 264 + index * 144), vault: key(d, 296 + index * 144) })).filter((r) => r.mint !== SYSTEM);
  return {
    pairType: d[75], activeId: v.getInt32(76, true), binStep: v.getUint16(80, true), status: d[82],
    mintX: key(d, 88), mintY: key(d, 120), reserveX: key(d, 152), reserveY: key(d, 184), rewards,
  };
}

export interface PositionState {
  pool: string; owner: string; lower: number; upper: number;
  /** this position's share of each of its bins, lowest bin first */
  shares: bigint[];
  /** a release point in the future means the position is locked and cannot be withdrawn yet */
  lockRelease: bigint;
}
/** A position account, or null if it is not one. Only the first 70 bins of an extended position are read. */
export function readPosition(d: Uint8Array): PositionState | null {
  if (d.length < POSITION_MIN_SIZE || !starts(d, POSITION_DISC)) return null;
  const v = view(d);
  const lower = v.getInt32(7912, true), upper = v.getInt32(7916, true);
  if (upper < lower) return null;
  const n = Math.min(MAX_WIDTH, upper - lower + 1);
  const shares: bigint[] = [];
  for (let i = 0; i < n; i++) shares.push(u128(v, 72 + i * 16));
  return { pool: key(d, 8), owner: key(d, 40), lower, upper, shares, lockRelease: v.getBigUint64(7992, true) };
}

export interface BinState { x: bigint; y: bigint; supply: bigint }
/** One bin-array account (70 bins): its index and, per bin, what it holds and the liquidity shares issued against it. */
export function readBinArray(d: Uint8Array): { index: number; pool: string; bins: BinState[] } | null {
  if (d.length < 56 + BIN_ARRAY_SIZE * 144 || !starts(d, BIN_ARRAY_DISC)) return null;
  const v = view(d);
  const bins: BinState[] = [];
  for (let i = 0; i < BIN_ARRAY_SIZE; i++) {
    const at = 56 + i * 144;
    bins.push({ x: v.getBigUint64(at, true), y: v.getBigUint64(at + 8, true), supply: u128(v, at + 32) });
  }
  return { index: Number(v.getBigInt64(8, true)), pool: key(d, 24), bins };
}

/** Which bin array a bin lives in (floor division, so bin −1 is in array −1). */
export const binArrayIndex = (binId: number) => Math.floor(binId / BIN_ARRAY_SIZE);
/** The bin arrays a range touches, lowest first. */
export function binArraysFor(lower: number, upper: number): number[] {
  const out: number[] = [];
  for (let i = binArrayIndex(lower); i <= binArrayIndex(upper); i++) out.push(i);
  return out;
}
/** The seed of a bin array's address: its index as a signed 64-bit little-endian number. */
export function binArraySeed(index: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, BigInt(index), true);
  return b;
}

/**
 * What a position holds right now, in raw units: its share of each bin's two tokens. Uncollected fees are not in
 * this (they are paid out on top when the position is withdrawn).
 */
export function positionHolds(p: PositionState, arrays: Map<number, BinState[]>): { x: bigint; y: bigint; complete: boolean } {
  let x = 0n, y = 0n, complete = p.upper - p.lower + 1 <= MAX_WIDTH;
  for (let i = 0; i < p.shares.length; i++) {
    const share = p.shares[i];
    if (share === 0n) continue;
    const id = p.lower + i, arr = arrays.get(binArrayIndex(id));
    const bin = arr?.[id - binArrayIndex(id) * BIN_ARRAY_SIZE];
    if (!bin || bin.supply === 0n) { complete = false; continue; }
    x += (bin.x * share) / bin.supply; y += (bin.y * share) / bin.supply;
  }
  return { x, y, complete };
}

// ---------------------------------------------------------------------------------------------------------------
// prices and ranges

/** The price of a bin in display units of Y per one X. */
export function binPrice(binId: number, binStep: number, decimalsX: number, decimalsY: number): number {
  return Math.pow(1 + binStep / 10_000, binId) * Math.pow(10, decimalsX - decimalsY);
}
/** How far the price is from the active bin after this many steps, as a part (0.05 = 5%). */
export const stepsAway = (steps: number, binStep: number) => Math.pow(1 + binStep / 10_000, steps) - 1;

export type Width = "tight" | "medium" | "wide";
export const WIDTHS: Width[] = ["tight", "medium", "wide"];
/** price steps on each side of the price when both tokens go in; one-sided ranges use twice this on their one side */
const EACH_SIDE: Record<Width, number> = { tight: 5, medium: 15, wide: 34 };

export interface Range {
  lower: number; upper: number;
  /** which tokens the range takes: both, or one side only */
  side: "both" | "x" | "y";
  /** how far below and above the current price the range reaches, as parts (−0.12, 0.12) */
  below: number; above: number;
}
/**
 * The run of bins a deposit goes into. With both tokens it is centred on the price. With only X (the first token)
 * it starts at the price and reaches up: the X is sold for Y as the price rises through it. With only Y it reaches
 * down from the price: the Y buys X as the price falls. Never wider than one position.
 */
export function planRange(activeId: number, binStep: number, hasX: boolean, hasY: boolean, width: Width): Range | null {
  if (!hasX && !hasY) return null;
  const n = EACH_SIDE[width];
  const side = hasX && hasY ? "both" : hasX ? "x" : "y";
  const lower = side === "x" ? activeId : activeId - (side === "y" ? 2 * n : n);
  const upper = side === "y" ? activeId : activeId + (side === "x" ? 2 * n : n);
  if (upper - lower + 1 > MAX_WIDTH) return null;
  return { lower, upper, side, below: stepsAway(lower - activeId, binStep), above: stepsAway(upper - activeId, binStep) };
}
/** Whether a range can be served by the pool's own bin map. */
export const withinBitmap = (lower: number, upper: number) => binArrayIndex(lower) >= -BITMAP_REACH && binArrayIndex(upper) < BITMAP_REACH;

/** How many bins the active one may have moved by before the deposit is refused, for a tolerance in percent. */
export const slipBins = (percent: number, binStep: number) => Math.max(1, Math.ceil(percent / (binStep / 100)));
/**
 * The same, never more than a fifth of the range. The program does not refuse a deposit whose range the price has
 * left: it lands with nothing in it (seen in simulation: an 11-bin range and a 25-bin tolerance on a pool of
 * small steps opened an empty position). Kept well inside the range, a price that moved that far fails instead
 * and the person is asked to try again.
 */
export const toleranceBins = (percent: number, binStep: number, lower: number, upper: number) => Math.max(1, Math.min(slipBins(percent, binStep), Math.floor((upper - lower + 1) / 5)));

/** A decimal number in text as raw token units, exactly ("1.5", 6 → 1500000n); null if it is not an amount that fits. */
export function unitsOf(text: string, decimals: number): bigint | null {
  const t = text.trim();
  if (!/^\d*\.?\d*$/.test(t) || !/\d/.test(t) || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  const [whole = "", frac = ""] = t.split(".");
  if (frac.length > decimals && /[1-9]/.test(frac.slice(decimals))) return null;   // finer than the token divides
  const raw = BigInt((whole || "0") + frac.slice(0, decimals).padEnd(decimals, "0"));
  return raw <= 0xffffffffffffffffn ? raw : null;
}

// ---------------------------------------------------------------------------------------------------------------
// instructions

const acct = (pubkey: string, isWritable = false, isSigner = false) => ({ pubkey, isSigner, isWritable });
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
class Writer {
  private parts: number[] = [];
  bytes(b: readonly number[] | Uint8Array) { for (const x of b) this.parts.push(x); return this; }
  u8(n: number) { this.parts.push(n & 255); return this; }
  u16(n: number) { return this.u8(n).u8(n >> 8); }
  u32(n: number) { return this.u16(n & 0xffff).u16(n >>> 16); }
  i32(n: number) { return this.u32(n >>> 0); }
  u64(n: bigint) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, n, true); return this.bytes(b); }
  i64(n: bigint) { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, n, true); return this.bytes(b); }
  out() { return b64(Uint8Array.from(this.parts)); }
}
/** "no transfer-hook accounts for X, none for Y": the remaining-accounts description every v2 instruction carries */
const NO_HOOKS = (w: Writer) => w.u32(2).u8(0).u8(0).u8(1).u8(0);

export function ixUnitLimit(units: number): PlainIx { return { programId: COMPUTE_BUDGET, accounts: [], data: new Writer().u8(2).u32(units).out() }; }
export function ixUnitPrice(microLamports: number): PlainIx { return { programId: COMPUTE_BUDGET, accounts: [], data: new Writer().u8(3).u64(BigInt(Math.max(0, Math.round(microLamports)))).out() }; }

/** Create the wallet's token account for a mint if it does not exist (does nothing if it does). */
export function ixAta(payer: string, ata: string, owner: string, mint: string, tokenProgram: string): PlainIx {
  return { programId: ATA_PROGRAM, accounts: [acct(payer, true, true), acct(ata, true), acct(owner), acct(mint), acct(SYSTEM), acct(tokenProgram)], data: new Writer().u8(1).out() };
}
/** Move SOL into the wallet's wrapped-SOL account and have the token program count it. */
export function ixWrap(owner: string, wsolAta: string, lamports: bigint): PlainIx[] {
  return [
    { programId: SYSTEM, accounts: [acct(owner, true, true), acct(wsolAta, true)], data: new Writer().u32(2).u64(lamports).out() },
    { programId: TOKEN, accounts: [acct(wsolAta, true)], data: new Writer().u8(17).out() },
  ];
}
/** Close the wrapped-SOL account: whatever it holds returns to the wallet as SOL. */
export function ixUnwrap(owner: string, wsolAta: string): PlainIx {
  return { programId: TOKEN, accounts: [acct(wsolAta, true), acct(owner, true), acct(owner, false, true)], data: new Writer().u8(9).out() };
}

export interface PoolAccounts {
  pool: string; mintX: string; mintY: string; reserveX: string; reserveY: string;
  programX: string; programY: string; eventAuthority: string;
  /** the pool's bin-map extension account, where one is passed; without it the program's own address stands in for "none" */
  bitmapExt?: string;
}
const ext = (p: PoolAccounts) => (p.bitmapExt ? acct(p.bitmapExt, true) : acct(LB_PROGRAM));
export function ixInitPosition(payer: string, position: string, pool: string, eventAuthority: string, lower: number, width: number): PlainIx {
  return {
    programId: LB_PROGRAM,
    accounts: [acct(payer, true, true), acct(position, true, true), acct(pool), acct(payer, false, true), acct(SYSTEM), acct(RENT), acct(eventAuthority), acct(LB_PROGRAM)],
    data: new Writer().bytes(DISC.initPosition).i32(lower).i32(width).out(),
  };
}
export function ixInitBinArray(pool: string, binArray: string, funder: string, index: number): PlainIx {
  return { programId: LB_PROGRAM, accounts: [acct(pool), acct(binArray, true), acct(funder, true, true), acct(SYSTEM)], data: new Writer().bytes(DISC.initBinArray).i64(BigInt(index)).out() };
}

export interface AddArgs {
  x: bigint; y: bigint;
  /** the active bin as we saw it, and how many bins it may have moved by */
  activeId: number; slipBins: number; lower: number; upper: number;
  /** what the active bin takes: the first token (true, for a deposit of X alone) or the second */
  favorX: boolean;
}
/**
 * Add liquidity spread evenly over the range ("spot" shape; the program's SpotImBalanced, which takes any two
 * amounts). The bin arrays the range touches follow the named accounts, lowest first.
 */
export function ixAdd(p: PoolAccounts, position: string, user: string, userX: string, userY: string, binArrays: string[], a: AddArgs): PlainIx {
  const w = new Writer().bytes(DISC.addByStrategy).u64(a.x).u64(a.y).i32(a.activeId).i32(a.slipBins).i32(a.lower).i32(a.upper).u8(6).u8(a.favorX ? 1 : 0).bytes(new Uint8Array(63));
  return {
    programId: LB_PROGRAM,
    accounts: [
      acct(position, true), acct(p.pool, true), ext(p), acct(userX, true), acct(userY, true), acct(p.reserveX, true), acct(p.reserveY, true),
      acct(p.mintX), acct(p.mintY), acct(user, false, true), acct(p.programX), acct(p.programY), acct(p.eventAuthority), acct(LB_PROGRAM),
      ...binArrays.map((b) => acct(b, true)),
    ],
    data: NO_HOOKS(w).out(),
  };
}
/** Take a part of the liquidity out of a run of the position's bins (10000 = all of it). */
export function ixRemove(p: PoolAccounts, position: string, user: string, userX: string, userY: string, binArrays: string[], from: number, to: number, bps: number): PlainIx {
  const w = new Writer().bytes(DISC.removeByRange).i32(from).i32(to).u16(bps);
  return {
    programId: LB_PROGRAM,
    accounts: [
      acct(position, true), acct(p.pool, true), ext(p), acct(userX, true), acct(userY, true), acct(p.reserveX, true), acct(p.reserveY, true),
      acct(p.mintX), acct(p.mintY), acct(user, false, true), acct(p.programX), acct(p.programY), acct(MEMO), acct(p.eventAuthority), acct(LB_PROGRAM),
      ...binArrays.map((b) => acct(b, true)),
    ],
    data: NO_HOOKS(w).out(),
  };
}
/** Pay out the fees a position has earned in a run of its bins. */
export function ixClaimFee(p: PoolAccounts, position: string, user: string, userX: string, userY: string, binArrays: string[], from: number, to: number): PlainIx {
  const w = new Writer().bytes(DISC.claimFee).i32(from).i32(to);
  return {
    programId: LB_PROGRAM,
    accounts: [
      acct(p.pool, true), acct(position, true), acct(user, false, true), acct(p.reserveX, true), acct(p.reserveY, true), acct(userX, true), acct(userY, true),
      acct(p.mintX), acct(p.mintY), acct(p.programX), acct(p.programY), acct(MEMO), acct(p.eventAuthority), acct(LB_PROGRAM),
      ...binArrays.map((b) => acct(b, true)),
    ],
    data: NO_HOOKS(w).out(),
  };
}
/** a reward a pool pays, with what is needed to collect it: its token's program and the wallet's account for it */
export interface RewardAccounts { index: number; mint: string; vault: string; program: string; userAccount: string }
/** Pay out what a position has earned of one of the pool's rewards, in a run of its bins. */
export function ixClaimReward(p: PoolAccounts, position: string, user: string, r: RewardAccounts, binArrays: string[], from: number, to: number): PlainIx {
  // "no transfer-hook accounts for the reward": one slice, of kind 2
  const w = new Writer().bytes(DISC.claimReward).u64(BigInt(r.index)).i32(from).i32(to).u32(1).u8(2).u8(0);
  return {
    programId: LB_PROGRAM,
    accounts: [
      acct(p.pool, true), acct(position, true), acct(user, false, true), acct(r.vault, true), acct(r.mint), acct(r.userAccount, true),
      acct(r.program), acct(MEMO), acct(p.eventAuthority), acct(LB_PROGRAM),
      ...binArrays.map((b) => acct(b, true)),
    ],
    data: w.out(),
  };
}
/** Close the position account if nothing is left in it; the SOL set aside for it returns to the wallet. */
export function ixCloseIfEmpty(position: string, user: string, eventAuthority: string): PlainIx {
  return { programId: LB_PROGRAM, accounts: [acct(position, true), acct(user, false, true), acct(user, true), acct(eventAuthority), acct(LB_PROGRAM)], data: new Writer().bytes(DISC.closeIfEmpty).out() };
}

// ---------------------------------------------------------------------------------------------------------------
// the whole of a deposit and of a withdrawal, in order (the compute-budget instructions go in front of these)

export interface UserAccounts { wallet: string; userX: string; userY: string }
/** a bin array a range touches: its address, its index, and whether it exists yet */
export interface ArrayRef { key: string; index: number; exists: boolean }

/**
 * Open a position over a range and put the two amounts in: the position, any bin arrays that do not exist yet,
 * the wallet's two token accounts (created if missing), SOL wrapped if one side is SOL and some of it goes in,
 * the deposit itself, and the wrapped-SOL account closed again so nothing is left in it.
 */
export function addInstructions(p: PoolAccounts, u: UserAccounts, position: string, range: Range, x: bigint, y: bigint, activeId: number, tolerance: number, arrays: ArrayRef[]): PlainIx[] {
  const wsol = p.mintX === WSOL ? { account: u.userX, amount: x } : p.mintY === WSOL ? { account: u.userY, amount: y } : null;
  return [
    ixInitPosition(u.wallet, position, p.pool, p.eventAuthority, range.lower, range.upper - range.lower + 1),
    ...arrays.filter((a) => !a.exists).map((a) => ixInitBinArray(p.pool, a.key, u.wallet, a.index)),
    ixAta(u.wallet, u.userX, u.wallet, p.mintX, p.programX), ixAta(u.wallet, u.userY, u.wallet, p.mintY, p.programY),
    ...(wsol && wsol.amount > 0n ? ixWrap(u.wallet, wsol.account, wsol.amount) : []),
    ixAdd(p, position, u.wallet, u.userX, u.userY, arrays.map((a) => a.key), { x, y, activeId, slipBins: tolerance, lower: range.lower, upper: range.upper, favorX: range.side === "x" }),
    ...(wsol ? [ixUnwrap(u.wallet, wsol.account)] : []),
  ];
}
/**
 * Take everything out of a position, collect its fees and any rewards the pool pays, and close it. A position with nothing in it skips the
 * removal (the program refuses to remove nothing); `arrays` empty means its bin arrays are not there at all, which
 * only an empty, never-funded position can have: it is simply closed.
 */
export function removeInstructions(p: PoolAccounts, u: UserAccounts, position: string, pos: { lower: number; upper: number; shares: bigint[] }, arrays: string[], rewards: RewardAccounts[] = []): PlainIx[] {
  const empty = pos.shares.every((s) => s === 0n);
  const wsolAccount = p.mintX === WSOL ? u.userX : p.mintY === WSOL ? u.userY : null;
  if (!arrays.length) return [ixCloseIfEmpty(position, u.wallet, p.eventAuthority)];
  return [
    ixAta(u.wallet, u.userX, u.wallet, p.mintX, p.programX), ixAta(u.wallet, u.userY, u.wallet, p.mintY, p.programY),
    ...(empty ? [] : [ixRemove(p, position, u.wallet, u.userX, u.userY, arrays, pos.lower, pos.upper, 10_000)]),
    ixClaimFee(p, position, u.wallet, u.userX, u.userY, arrays, pos.lower, pos.upper),
    // a pool's rewards, each into the wallet's account for that token; with any left unclaimed the position would not close
    ...rewards.flatMap((r) => [ixAta(u.wallet, r.userAccount, u.wallet, r.mint, r.program), ixClaimReward(p, position, u.wallet, r, arrays, pos.lower, pos.upper)]),
    ixCloseIfEmpty(position, u.wallet, p.eventAuthority),
    ...(wsolAccount ? [ixUnwrap(u.wallet, wsolAccount)] : []),
  ];
}
/** A compute-unit limit from what a simulation used: a quarter more and a little, never over the chain's most. */
export const unitsFor = (used: number) => Math.min(1_400_000, Math.ceil(used * 1.25) + 20_000);

// ---------------------------------------------------------------------------------------------------------------
// what a built transaction must pass before a wallet is shown it

const KNOWN_PROGRAMS = new Set([LB_PROGRAM, SYSTEM, TOKEN, TOKEN_2022, ATA_PROGRAM, COMPUTE_BUDGET]);
/**
 * Why a built transaction must not be shown to the wallet, or null. It pays for itself, only this wallet signs
 * (plus, when a position is being opened, that position's own new address), every instruction goes to a program
 * this is meant to call, and it fits.
 */
export function refuseLp(wallet: string, payer: string, ixs: PlainIx[], newPosition: string | null, size: number): string | null {
  if (payer !== wallet) return "The transaction is not paid by this wallet.";
  const signers = new Set(ixs.flatMap((i) => i.accounts.filter((a) => a.isSigner).map((a) => a.pubkey)));
  if (!signers.has(wallet)) return "The transaction is not signed by this wallet.";
  for (const s of signers) if (s !== wallet && s !== newPosition) return "The transaction asks for a signature other than this wallet's.";
  if (newPosition && !signers.has(newPosition)) return "The transaction does not open the position it was asked to.";
  if (ixs.some((i) => !KNOWN_PROGRAMS.has(i.programId))) return "The transaction calls a program this does not expect.";
  if (size > 1232) return "This is too large for one transaction. Try a narrower range.";
  return null;
}

/** Why a pool cannot be provided to here, or null. */
export function refusePool(pool: PoolState): string | null {
  if (pool.status !== 0) return "This pool is not taking deposits right now.";
  // the program's kinds: 0 permissionless, 1 permissioned, 2 permissionless with its creator's settings, 3 permissionless (v2)
  if (pool.pairType === 1 || pool.pairType > 3) return "This pool restricts who can provide to it.";
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// what a wallet has in pools, as Meteora's data service reports it (dlmm.datapi.meteora.ag/portfolio/open?user=)

export interface LpHolding {
  pool: string; name: string; mintX: string; mintY: string; symbolX: string; symbolY: string; binStep: number;
  balanceUsd: number; feesUsd: number;
  positions: string[];
  /** positions the price has left: they are earning nothing */
  outOfRange: string[];
}
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const num = (v: unknown) => { const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN; return Number.isFinite(n) && n > 0 ? n : 0; };
const sym = (v: unknown) => (typeof v === "string" ? v.replace(/[^\x20-\x7E]/g, "").trim().slice(0, 16) : "") || "?";
const addresses = (v: unknown) => (Array.isArray(v) ? v.filter((a): a is string => typeof a === "string" && ADDRESS.test(a)).slice(0, 40) : []);

/* eslint-disable @typescript-eslint/no-explicit-any */
export function shapeHoldings(raw: unknown, mint?: string): LpHolding[] {
  const pools = raw && typeof raw === "object" && Array.isArray((raw as { pools?: unknown }).pools) ? ((raw as { pools: any[] }).pools) : [];
  const out: LpHolding[] = [], seen = new Set<string>();
  for (const p of pools) {
    const pool = typeof p?.poolAddress === "string" ? p.poolAddress : "";
    if (!ADDRESS.test(pool) || seen.has(pool) || !ADDRESS.test(p.tokenXMint) || !ADDRESS.test(p.tokenYMint)) continue;
    if (mint && p.tokenXMint !== mint && p.tokenYMint !== mint) continue;
    const positions = addresses(p.listPositions);
    if (!positions.length) continue;
    seen.add(pool);
    const inList = new Set(positions);
    out.push({
      pool, mintX: p.tokenXMint, mintY: p.tokenYMint, symbolX: sym(p.tokenX), symbolY: sym(p.tokenY), name: sym(p.tokenX) + "-" + sym(p.tokenY),
      binStep: num(p.binStep), balanceUsd: num(p.balances), feesUsd: num(p.unclaimedFees),
      positions, outOfRange: addresses(p.positionsOutOfRange).filter((a) => inList.has(a)),
    });
  }
  return out.sort((a, b) => b.balanceUsd - a.balanceUsd);
}
/* eslint-enable @typescript-eslint/no-explicit-any */
