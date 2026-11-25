/**
 * Raydium LaunchLab, the bonding curve under stonk.fun, letsbonk and LaunchLab's own launches. A launch's pool is the
 * program address ["pool", token mint, quote mint]; stonk.fun lets the creator pick the quote (SOL, USDC or a
 * tokenized stock such as SPYx), so finding the pool means knowing, or trying, the quote.
 *
 * PoolState (after the 8-byte discriminator): epoch u64, auth_bump u8, status u8 (0 trading on the curve, then
 * migrating and migrated), base and quote decimals, migrate_type, then u64s: supply, total_base_sell, virtual_base,
 * virtual_quote, real_base, real_quote, total_quote_fund_raising, ...; base_mint at 205 and quote_mint at 237.
 * Checked against a live stonk.fun pool on 17 Nov 2026 (D63EGQ…, quoted in Xs3oZw…).
 */
import { PublicKey } from "@solana/web3.js";

export const LAUNCHLAB = "LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj";
/** the launchpads Jupiter names whose launches sit on LaunchLab */
const ON_LAUNCHLAB = new Set(["raydium-launchlab", "stonkfun", "letsbonk.fun", "bonk"]);
export const onLaunchLab = (launchpad?: string | null, meta?: string | null) => ON_LAUNCHLAB.has(launchpad || "") || meta === "raydium-launchlab";

export function poolOf(mint: string, quote: string): string {
  return PublicKey.findProgramAddressSync([Buffer.from("pool"), new PublicKey(mint).toBuffer(), new PublicKey(quote).toBuffer()], new PublicKey(LAUNCHLAB))[0].toBase58();
}

export interface LaunchPool { status: number; raised: bigint; goal: bigint; platform: string; base: string; quote: string }
export function decodePool(b: Buffer): LaunchPool | null {
  if (b.length < 269) return null;
  return {
    status: b[17],
    raised: b.readBigUInt64LE(61),
    goal: b.readBigUInt64LE(69),
    platform: new PublicKey(b.subarray(173, 205)).toBase58(),
    base: new PublicKey(b.subarray(205, 237)).toBase58(),
    quote: new PublicKey(b.subarray(237, 269)).toBase58(),
  };
}
/** How far along the curve: the quote raised over the amount that graduates it; a pool past trading is done. */
export function progress(p: LaunchPool): number {
  if (p.status !== 0) return 1;
  if (p.goal <= 0n) return 0;
  return Math.max(0, Math.min(1, Number(p.raised) / Number(p.goal)));
}
/**
 * The pool a launch transaction made, from LaunchLab's initialize instruction: its accounts run payer, creator,
 * global config, platform config, authority, pool, token mint, quote mint. Trusted only when the pool is the program
 * address of that mint and quote.
 */
export function poolFromInit(accounts: string[], mint: string): { pool: string; quote: string } | null {
  if (accounts.length < 8 || accounts[6] !== mint) return null;
  const pool = accounts[5], quote = accounts[7];
  try { return poolOf(mint, quote) === pool ? { pool, quote } : null; } catch { return null; }
}
