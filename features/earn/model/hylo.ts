/**
 * Hylo (hylo.so): a dollar, its earn pool and leverage tokens, all minted and redeemed by the protocol at its own
 * price (net asset value), so a trade has no pool to slip against.
 *
 * - hyUSD: a dollar backed by a pool of collateral (staked SOL, BTC, ETH, HYPE, ...).
 * - eHYUSD: hyUSD in the earn pool. It grows against hyUSD every epoch from the staking yield of the collateral and
 *   the rate leverage holders pay; it never holds a leverage token.
 * - xSOL, xBTC, xETH, ...: the rest of each collateral pool after its hyUSD is paid, so they move by more than the
 *   asset (the leverage moves with the pool). No liquidation and no funding; leverage tokens on outside collateral
 *   pay a borrow rate to the earn pool.
 *
 * Every user move goes through Hylo's router (one instruction: from token, to token, amount, slippage). This file
 * holds the parts that need no network: the accounts each instruction takes (from the published IDL), the router's
 * instruction data, the pair accounts' layout and the arithmetic.
 */
import { PublicKey } from "@solana/web3.js";
import { HYLO_IDL } from "./hyloidl.ts";

export const HYLO_ROUTER = HYLO_IDL.router.address;
export const HYLO_EXCHANGE = HYLO_IDL.exchange.address;
export const HYLO_EARN_POOL = HYLO_IDL.earn_pool.address;
/** Hylo's own lookup table (hylo-clients util.rs): keeps two router calls inside one transaction. */
export const HYLO_LOOKUP_TABLE = "71Upv8sJ7wtMpX95ndwVWJvCG3QtpDdVrsh2uJXJvtUz";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOL_USD_FEED = "7AviUf9nL62mcxNbQGKm4nKDQnPjswo6c5MX4D57HmyE";
export const USDC_USD_FEED = "6HAuqASbHEh4w4REJEUUUCginTLfj1kwCh215ZLtMkrT";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

const enc = (s: string) => Buffer.from(s, "utf8");
const pda = (program: string, seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, new PublicKey(program))[0].toBase58();
export const ata = (owner: string, mint: string, tokenProgram = TOKEN) => pda(ATA_PROGRAM, [new PublicKey(owner).toBuffer(), new PublicKey(tokenProgram).toBuffer(), new PublicKey(mint).toBuffer()]);

export const HYUSD_MINT = pda(HYLO_EXCHANGE, [enc("hyUSD")]);
export const XSOL_MINT = pda(HYLO_EXCHANGE, [enc("xSOL")]);
export const EHYUSD_MINT = pda(HYLO_EARN_POOL, [enc("staked_hyUSD")]);
export const EXO_REGISTRY = pda(HYLO_ROUTER, [enc("exo_registry")]);
export const exoPairOf = (collateralMint: string) => pda(HYLO_EXCHANGE, [enc("exo_pair"), new PublicKey(collateralMint).toBuffer()]);
export const exoVaultAuthOf = (collateralMint: string) => pda(HYLO_EXCHANGE, [enc("exo_vault_auth"), new PublicKey(collateralMint).toBuffer()]);
export const exoLeverMintOf = (collateralMint: string) => pda(HYLO_EXCHANGE, [enc("exo_levercoin"), new PublicKey(collateralMint).toBuffer()]);
/** every Hylo token has 6 decimals */
export const HYLO_DECIMALS = 6;

type Seed = { kind: "const"; value: readonly number[] } | { kind: "account"; path: string } | { kind: "arg"; path: string };
type IdlAccount = { name: string; writable?: boolean; signer?: boolean; address?: string; pda?: { seeds: readonly Seed[]; program?: { kind: "const"; value: readonly number[] } | { kind: "account"; path: string } } };
type Program = "router" | "exchange" | "earn_pool";
export type Meta = { pubkey: string; isSigner: boolean; isWritable: boolean };

/**
 * The accounts of one instruction in the IDL's order. Accounts with an address or seeds are derived (an account a
 * seed names may come later in the list, so this repeats until nothing changes); the rest come from `given`. An
 * account left unknown is an error, never a guess.
 */
export function accountsOf(program: Program, ix: string, given: Record<string, string>): Meta[] {
  const def = HYLO_IDL[program];
  const found = def.instructions.find((i) => i.name === ix);
  if (!found) throw new Error("Hylo has no " + ix);
  const list = found.accounts as readonly IdlAccount[];
  const known: Record<string, string> = { program: def.address, ...given };
  for (let pass = 0; pass < 4; pass++) {
    for (const a of list) {
      if (known[a.name]) continue;
      if (a.address) { known[a.name] = a.address; continue; }
      if (!a.pda) continue;
      const parts: Buffer[] = [];
      let ok = true;
      for (const s of a.pda.seeds) {
        if (s.kind === "const") parts.push(Buffer.from(s.value));
        else if (s.kind === "account" && known[s.path]) parts.push(new PublicKey(known[s.path]).toBuffer());
        else { ok = false; break; }
      }
      const prog = a.pda.program;
      let owner: string | null = def.address;
      if (prog?.kind === "const") owner = new PublicKey(Uint8Array.from(prog.value)).toBase58();
      else if (prog?.kind === "account") owner = known[prog.path] || null;
      if (ok && owner) known[a.name] = pda(owner, parts);
    }
  }
  return list.map((a) => {
    const k = known[a.name];
    if (!k) throw new Error("Hylo " + ix + ": no " + a.name);
    return { pubkey: k, isSigner: !!a.signer, isWritable: !!a.writable };
  });
}

/** route_v2's discriminator: sha256("global:route_v2")[0..8], as the IDL gives it */
const ROUTE_V2 = [187, 100, 250, 204, 49, 196, 175, 20];
export interface Slippage { expected: bigint; decimals: number; bps: number }
/**
 * The router's instruction data: from token, to token, amount in base units, and the least it may pay (the expected
 * amount and a tolerance in basis points, as Hylo's SlippageConfig: two UFixValue64, bits then exponent).
 */
export function routeData(from: string, to: string, amount: bigint, slip?: Slippage): Buffer {
  const head = Buffer.alloc(8 + 32 + 32 + 8);
  Buffer.from(ROUTE_V2).copy(head, 0);
  new PublicKey(from).toBuffer().copy(head, 8);
  new PublicKey(to).toBuffer().copy(head, 40);
  head.writeBigUInt64LE(amount, 72);
  if (!slip) return Buffer.concat([head, Buffer.from([0])]);
  const s = Buffer.alloc(1 + 9 + 9);
  s[0] = 1;
  s.writeBigUInt64LE(slip.expected, 1); s.writeInt8(-slip.decimals, 9);
  s.writeBigUInt64LE(BigInt(Math.round(slip.bps)), 10); s.writeInt8(-4, 18);
  return Buffer.concat([head, s]);
}
/** The router call's accounts: its registry, then the inner instruction's own accounts. */
export function routeAccounts(inner: Meta[]): Meta[] {
  return [{ pubkey: EXO_REGISTRY, isSigner: false, isWritable: false }, ...inner];
}

/** A UFixValue64: 64 bits and a decimal exponent. */
const ufix = (b: Buffer, o: number) => Number(b.readBigUInt64LE(o)) * 10 ** b.readInt8(o + 8);
/** The leverage pairs the router knows, from its registry account (collateral mint, leverage token mint). */
export function decodeRegistry(b: Buffer): { collateral: string; lever: string }[] {
  const n = b[8], out: { collateral: string; lever: string }[] = [];
  for (let i = 0; i < n && 16 + (i + 1) * 64 <= b.length; i++) {
    const o = 16 + i * 64;
    out.push({ collateral: new PublicKey(b.subarray(o, o + 32)).toBase58(), lever: new PublicKey(b.subarray(o + 32, o + 64)).toBase58() });
  }
  return out;
}
export interface ExoPairState { collateral: string; oracle: string; stable: number; harvestEpoch: number; toPool: number; borrowFee: number; paused: boolean; capLimit: number }
/**
 * An ExoPair account (exchange IDL, after the 8-byte discriminator): the hyUSD its collateral backs (virtual
 * stablecoin supply), the last borrow-rate harvest (epoch and hyUSD paid to the earn pool), and whether it is paused.
 */
export function decodeExoPair(b: Buffer): ExoPairState {
  return {
    collateral: new PublicKey(b.subarray(8, 40)).toBase58(),
    oracle: new PublicKey(b.subarray(44, 76)).toBase58(),
    stable: ufix(b, 134),
    harvestEpoch: Number(b.readBigUInt64LE(161)),
    toPool: ufix(b, 178),
    borrowFee: ufix(b, 277),
    paused: b[286] === 1,
    capLimit: ufix(b, 287),
  };
}

/**
 * A Pyth price account (PriceUpdateV2, the oracle each pair names): the price Hylo itself values the collateral at.
 * After the discriminator and write authority comes the verification level, one byte for Full and two for Partial,
 * then the message: feed id, price (i64), confidence, exponent (i32), publish time.
 */
export function pythPrice(b: Buffer): { price: number; at: number } | null {
  if (b.length < 42 + 32 + 28) return null;
  const o = (b[40] === 1 ? 41 : 42) + 32;
  const raw = Number(b.readBigInt64LE(o)), exp = b.readInt32LE(o + 16), at = Number(b.readBigInt64LE(o + 20));
  const price = raw * 10 ** exp;
  return price > 0 && Number.isFinite(price) ? { price, at } : null;
}
/** A token account's amount and a mint's supply, from their raw bytes. */
export const tokenAmount = (b: Buffer | null) => (b && b.length >= 72 ? b.readBigUInt64LE(64) : 0n);
export const mintSupply = (b: Buffer | null) => (b && b.length >= 45 ? { supply: b.readBigUInt64LE(36), decimals: b[44] } : null);

/** Solana epochs in a year, Hylo's own annualising convention (hylo-stats EPOCHS_PER_YEAR). */
export const EPOCHS_PER_YEAR = 182;
/** A pool's value after its hyUSD is paid, and what that does to the leverage token: price and leverage. */
export function leverOf(collateralUsd: number, stableUsd: number, leverSupply: number): { nav: number; leverage: number; ratio: number } | null {
  const equity = collateralUsd - stableUsd;
  if (!(collateralUsd > 0) || !(equity > 0) || !(leverSupply > 0)) return null;
  return { nav: equity / leverSupply, leverage: collateralUsd / equity, ratio: stableUsd > 0 ? collateralUsd / stableUsd : Infinity };
}
/** A rate per epoch, compounded over a year. */
export const yearly = (perEpoch: number, epochs = EPOCHS_PER_YEAR) => (perEpoch > 0 ? (1 + perEpoch) ** epochs - 1 : 0);
/**
 * The earn pool's rate, the way Hylo's own stats compute it ("naive APY"): every stream harvested at the latest
 * epoch (the staking yield, and each leverage pair's borrow rate) over the hyUSD in the pool, compounded.
 */
export function earnApy(pool: number, streams: { epoch: number; toPool: number }[]): number {
  if (!(pool > 0) || !streams.length) return 0;
  const last = Math.max(...streams.map((s) => s.epoch));
  const paid = streams.filter((s) => s.epoch === last).reduce((s, x) => s + x.toPool, 0);
  return yearly(paid / pool);
}
/**
 * What holding a leverage token on outside collateral costs a year: the last epoch's borrow-rate harvest, before
 * the protocol's share, over the leverage token's value.
 */
export function leverCost(toPool: number, borrowFee: number, leverValue: number): number {
  if (!(leverValue > 0) || !(toPool > 0)) return 0;
  return ((toPool / Math.max(0.01, 1 - borrowFee)) / leverValue) * EPOCHS_PER_YEAR;
}
