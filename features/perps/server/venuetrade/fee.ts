/**
 * Our fee on orders placed on other venues.
 *
 * Neither venue pays an interface today: Jupiter Perps has no builder program open to us, and GMX-Solana's builder
 * fee is capped at zero on chain until GMX raises the cap (checked 2026-11-11: `set_builder_fee_factor` is refused
 * with BuilderFeeFactorExceedsMaxFactor for any rate). So the fee is what interfaces on other chains charge as a
 * builder fee — a few basis points of the position size — taken as a plain SOL transfer to our treasury inside
 * the same transaction as the order. It is paid when the order is placed; the ticket says so.
 *
 * VENUE_FEE_BPS: default 2 (0.02% per order, the same as on Phoenix: one rate for a perp order on every venue; Phantom charges 0.05% a side on Hyperliquid, Based 0.025%). 0 turns it off.
 */
import { PERP_FEE_BPS } from "../../../fees/model";
import "server-only";
import { PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";

export const VENUE_FEE_BPS = Math.max(0, Math.min(10, Number(process.env.VENUE_FEE_BPS ?? process.env.JUP_PERPS_FEE_BPS ?? PERP_FEE_BPS)));
const TREASURY = (process.env.SWAP_TREASURY_PUBKEY || process.env.EVERYTICK_BUILDER_PUBKEY || "").trim();
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** below this the transfer is noise (and a new treasury account could not even receive it) */
const MIN_LAMPORTS = 5000;

export const venueFeeOn = () => VENUE_FEE_BPS > 0 && ADDRESS.test(TREASURY);
export interface VenueFee { lamports: number; usd: number; bps: number }
/** The fee for an order of this size, or null when there is none to take. */
export function venueFee(sizeUsd: number, solUsd: number | null): VenueFee | null {
  if (!venueFeeOn() || !(sizeUsd > 0) || !solUsd || !(solUsd > 0)) return null;
  const usd = sizeUsd * VENUE_FEE_BPS / 10_000;
  const lamports = Math.floor((usd / solUsd) * 1e9);
  return lamports >= MIN_LAMPORTS ? { lamports, usd, bps: VENUE_FEE_BPS } : null;
}
export function venueFeeIx(payer: PublicKey, fee: VenueFee): TransactionInstruction {
  return SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(TREASURY), lamports: fee.lamports });
}
export const feeLabel = (fee: VenueFee) => "everytick fee (" + (fee.bps / 100).toFixed(2) + "%)";
export const FEE_NOTE = "The everytick fee is paid when the order is placed.";
