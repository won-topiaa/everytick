/**
 * Non-custodial Unified Dollar ($) & Optional Idle USDG Cash Management Model.
 *
 * - Treats USDC + USDG (+ free Phoenix margin) as a single unified "$" balance in the UI.
 * - When the optional "Hold idle $ as USDG" toggle is ON, unused USDC is parked as Paxos USDG
 *   inside the trader's own wallet (non-custodial).
 * - On any order (Perp / Spot / Predict), only the exact needed amount is atomically converted
 *   USDG -> USDC (and directly deposited to Phoenix in 1 TX for Perps), leaving remaining USDG untouched.
 * - External USDG brought into the wallet is automatically recognized and spent the exact same way.
 */

import { rawPayment } from "../../spot/model/convertamount.ts";
import type { SwapQuoteRequest } from "../../spot/swapclient.ts";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDG_MINT = "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH";

export function stableQuoteRequest(inputMint: string, outputMint: string, uiAmount: number, deposit?: "phoenix"): SwapQuoteRequest {
  const raw = rawPayment(String(uiAmount), { decimals: 6, multiplier: 1 });
  if (!raw) throw new Error("Invalid stable conversion amount.");
  return { inputMint, outputMint, amount: String(raw), slippageBps: 30, deposit };
}

const USDG_PREF_PREFIX = "et-usdg-hold-v1:";

export function readUsdgHoldPref(owner: string | null | undefined): boolean {
  if (!owner || typeof window === "undefined") return false;
  try {
    return localStorage.getItem(USDG_PREF_PREFIX + owner) === "1";
  } catch {
    return false;
  }
}

export function writeUsdgHoldPref(owner: string, enabled: boolean): void {
  if (!owner || typeof window === "undefined") return;
  try {
    localStorage.setItem(USDG_PREF_PREFIX + owner, enabled ? "1" : "0");
    window.dispatchEvent(new Event("et-usdg-pref"));
  } catch {
    /* ignore storage quota */
  }
}

export interface UnifiedDollarBalance {
  /** Single "$" number shown across the terminal: wallet USDC + wallet USDG + free Phoenix margin */
  totalUsd: number;
  /** Liquid dollars inside the Solana wallet (USDC + USDG) */
  walletDollarUsd: number;
  walletUsdc: number;
  walletUsdg: number;
  freeMarginUsdc: number;
}

export function computeUnifiedDollar(opts: {
  walletUsdc: number;
  walletUsdg: number;
  freeMarginUsdc: number;
}): UnifiedDollarBalance {
  const walletUsdc = Math.max(0, Number.isFinite(opts.walletUsdc) ? opts.walletUsdc : 0);
  const walletUsdg = Math.max(0, Number.isFinite(opts.walletUsdg) ? opts.walletUsdg : 0);
  const freeMarginUsdc = Math.max(0, Number.isFinite(opts.freeMarginUsdc) ? opts.freeMarginUsdc : 0);
  const walletDollarUsd = walletUsdc + walletUsdg;
  return {
    totalUsd: walletDollarUsd + freeMarginUsdc,
    walletDollarUsd,
    walletUsdc,
    walletUsdg,
    freeMarginUsdc,
  };
}

export interface DollarFundingPlan {
  ok: boolean;
  /** Dollars already covered by wallet USDC (no swap needed) */
  useWalletUsdc: number;
  /** Exact USDG amount to convert USDG -> USDC (1-TX atomic swap/deposit); remaining USDG stays parked */
  convertUsdg: number;
  /** Exact free margin USDC to pull if wallet USDC + USDG still isn't enough */
  pullMarginUsdc: number;
  /** Remaining USDG that stays parked in the user's wallet after this order */
  remainingUsdg: number;
  totalAvailable: number;
  shortfall: number;
}

/**
 * Computes the minimal-friction funding split for a dollar order:
 *   1. Spend wallet USDC first (0 swaps).
 *   2. Convert ONLY the exact remaining deficit from wallet USDG -> USDC (preserving remaining USDG).
 *   3. Pull any remaining deficit from Phoenix free margin (for Spot/Predict).
 */
export function planDollarFunding(opts: {
  neededUsd: number;
  walletUsdc: number;
  walletUsdg: number;
  freeMarginUsdc: number;
}): DollarFundingPlan {
  const needed = Math.max(0, Number.isFinite(opts.neededUsd) ? opts.neededUsd : 0);
  const bal = computeUnifiedDollar(opts);

  if (needed <= bal.walletUsdc + 1e-6) {
    return {
      ok: true,
      useWalletUsdc: needed,
      convertUsdg: 0,
      pullMarginUsdc: 0,
      remainingUsdg: bal.walletUsdg,
      totalAvailable: bal.totalUsd,
      shortfall: 0,
    };
  }

  if (needed > bal.totalUsd + 1e-4) {
    return {
      ok: false,
      useWalletUsdc: bal.walletUsdc,
      convertUsdg: 0,
      pullMarginUsdc: 0,
      remainingUsdg: bal.walletUsdg,
      totalAvailable: bal.totalUsd,
      shortfall: needed - bal.totalUsd,
    };
  }

  const afterUsdc = Math.max(0, needed - bal.walletUsdc);
  // 1-cent cushion in integer cents so 0-1bps stable swap never lands $0.001 short
  const wantUsdgCents = Math.ceil(afterUsdc * 100 - 1e-6) + 1;
  const convertUsdg = bal.walletUsdg >= 0.01 ? Math.min(bal.walletUsdg, wantUsdgCents / 100) : 0;
  const remainingUsdg = Math.max(0, Number((bal.walletUsdg - convertUsdg).toFixed(6)));

  const afterUsdg = Math.max(0, afterUsdc - convertUsdg);
  const pullMarginUsdc =
    afterUsdg > 1e-4 && bal.freeMarginUsdc >= 0.01
      ? Math.min(bal.freeMarginUsdc, (Math.ceil(afterUsdg * 100 - 1e-6) + 1) / 100)
      : 0;

  return {
    ok: true,
    useWalletUsdc: bal.walletUsdc,
    convertUsdg: Number(convertUsdg.toFixed(2)),
    pullMarginUsdc: Number(pullMarginUsdc.toFixed(2)),
    remainingUsdg,
    totalAvailable: bal.totalUsd,
    shortfall: 0,
  };
}
