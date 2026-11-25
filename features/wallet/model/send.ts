import { amountText } from "../../../lib/amount.ts";
/**
 * Sending from the wallet sheet: the rules that do not need the chain (tested). An amount as typed, in a token's
 * smallest unit, exactly (no floating point on the way); an address that can be one; what is left to send.
 */
export const SOL_MINT = "So11111111111111111111111111111111111111112";
/** lamports kept back when sending SOL "max": the network fee, and room for one more */
export const SOL_KEEP = 10_000_000n; // 0.01 SOL

/** "1,234.5" with 6 decimals → 1234500000n; null when it is not an amount or has more decimals than the token. */
export function toUnits(typed: string, decimals: number): bigint | null {
  const s = amountText(typed);
  if (s == null || !/^\d*\.?\d*$/.test(s) || s === ".") return null;
  const [i, f = ""] = s.split(".");
  if (f.length > decimals) return null;
  const n = BigInt((i || "0") + f.padEnd(decimals, "0"));
  return n > 0n ? n : null;
}
/** 1234500000n with 6 decimals → "1234.5" */
export function fromUnits(n: bigint, decimals: number): string {
  const s = n.toString().padStart(decimals + 1, "0");
  const i = s.slice(0, s.length - decimals), f = decimals ? s.slice(s.length - decimals).replace(/0+$/, "") : "";
  return f ? i + "." + f : i;
}
export const isAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim());

/** What can be sent of a balance: all of a token; for SOL, all but what pays for this and the next transaction. */
export function sendable(balance: bigint, mint: string): bigint {
  if (mint !== SOL_MINT) return balance;
  return balance > SOL_KEEP ? balance - SOL_KEEP : 0n;
}

/** Why the Send button is off, in words; null when it can go. */
export function sendProblem(o: { to: string; me: string; units: bigint | null; max: bigint }): string | null {
  if (!o.to.trim()) return "Paste the address to send to.";
  if (!isAddress(o.to)) return "That is not a Solana address.";
  if (o.to.trim() === o.me) return "That is this wallet.";
  if (o.units == null) return "Enter an amount.";
  if (o.units > o.max) return "More than this wallet can send.";
  return null;
}
