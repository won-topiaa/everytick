/**
 * Unified single-wallet buying power math across Spot, Prediction Markets, and Perps Margin.
 * Computes conservatively how much USDC sitting in Phoenix Cross Margin (subaccount 0) is free
 * and withdrawable so Spot/Predict orders can pull it transparently in 1 click without ever
 * risking liquidation or margin rejection on open perp positions.
 */

const QUOTE_LOTS_PER_USD = 1e6;
// Conservative 25% reserve on open notional (4x floor) when live marks aren't loaded on non-perp desks
const CONSERVATIVE_OPEN_MARGIN_FRAC = 0.25;

export interface FreeCrossMarginSummary {
  /** Free withdrawable USDC in Phoenix cross subaccount 0 */
  freeUsdc: number;
  /** Total USDC posted in Phoenix cross subaccount 0 */
  totalCrossUsdc: number;
  /** Whether subaccount 0 currently holds any open positions or resting orders */
  hasOpenPerps: boolean;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function readFreeCrossUsdc(payload: Record<string, unknown> | null | undefined): FreeCrossMarginSummary {
  if (!payload || typeof payload !== "object") {
    return { freeUsdc: 0, totalCrossUsdc: 0, hasOpenPerps: false };
  }
  const subs: any[] = (payload as any)?.state?.snapshot?.subaccounts || [];
  const cross = subs.find((x) => Number(x?.subaccountIndex) === 0);
  if (!cross) return { freeUsdc: 0, totalCrossUsdc: 0, hasOpenPerps: false };

  const rawUsdc = Number(cross.collateral);
  const totalCrossUsdc = Number.isFinite(rawUsdc) && rawUsdc > 0 ? rawUsdc / QUOTE_LOTS_PER_USD : 0;
  if (!(totalCrossUsdc > 0.01)) {
    return { freeUsdc: 0, totalCrossUsdc: 0, hasOpenPerps: false };
  }

  const openPositions: any[] = (cross.positions || []).filter((p: any) => {
    const lots = Number(p?.basePositionLots ?? 0);
    return Number.isFinite(lots) && lots !== 0;
  });
  const openOrders: any[] = (cross.orders || []).filter((o: any) => {
    const lots = Number(o?.baseLots ?? o?.size ?? 0);
    return Number.isFinite(lots) && lots > 0;
  });

  if (openPositions.length === 0 && openOrders.length === 0) {
    return {
      freeUsdc: Math.floor(totalCrossUsdc * 100) / 100,
      totalCrossUsdc,
      hasOpenPerps: false,
    };
  }

  // If resting orders or positions exist, reserve conservative margin from entry notional so withdrawals stay safe.
  const decimalsMap: Record<string, number> = ((payload as any)?.decimals || {}) as Record<string, number>;
  let reservedUsd = 0;
  for (const p of openPositions) {
    const dec = decimalsMap[String(p.symbol || "")];
    const entry = Number(p.entryPriceUsd);
    const lots = Math.abs(Number(p.basePositionLots));
    if (typeof dec !== "number" || !Number.isInteger(dec) || !(entry > 0) || !(lots > 0)) {
      // Unknown market decimals -> never risk an unsafe auto-pull while leveraged
      return { freeUsdc: 0, totalCrossUsdc, hasOpenPerps: true };
    }
    const baseSize = lots / Math.pow(10, dec);
    reservedUsd += baseSize * entry * CONSERVATIVE_OPEN_MARGIN_FRAC;
  }
  if (openOrders.length > 0) {
    // Also reserve a conservative $25 buffer per resting order when live book marks aren't loaded
    reservedUsd += openOrders.length * 25;
  }

  const rawFree = Math.max(0, totalCrossUsdc - reservedUsd);
  return {
    freeUsdc: Math.floor(rawFree * 100) / 100,
    totalCrossUsdc,
    hasOpenPerps: true,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface MarginPullPlan {
  ok: boolean;
  /** Exact USDC amount to pull from Phoenix cross margin into the wallet (0 if wallet already covers it) */
  pullUsdc: number;
  /** Combined buying power (wallet USDC + free margin USDC) */
  totalAvailable: number;
  /** Remaining deficit if totalAvailable is still insufficient */
  shortfall: number;
}

export function computeMarginPullPlan(opts: {
  neededUsdc: number;
  walletUsdc: number;
  freeMarginUsdc: number;
}): MarginPullPlan {
  const needed = Math.max(0, Number.isFinite(opts.neededUsdc) ? opts.neededUsdc : 0);
  const wallet = Math.max(0, Number.isFinite(opts.walletUsdc) ? opts.walletUsdc : 0);
  const free = Math.max(0, Number.isFinite(opts.freeMarginUsdc) ? opts.freeMarginUsdc : 0);
  const totalAvailable = wallet + free;

  if (needed <= wallet + 1e-6) {
    return { ok: true, pullUsdc: 0, totalAvailable, shortfall: 0 };
  }

  if (needed > totalAvailable + 1e-4) {
    return { ok: false, pullUsdc: 0, totalAvailable, shortfall: needed - totalAvailable };
  }

  const deficit = needed - wallet;
  // Add an exact 1-cent rounding cushion in integer cents (no IEEE-754 float drift), capped at free margin
  const pullCents = Math.ceil(deficit * 100 - 1e-6) + 1;
  const pullUsdc = Math.min(free, pullCents / 100);
  return {
    ok: true,
    pullUsdc: Math.max(0.01, Number(pullUsdc.toFixed(2))),
    totalAvailable,
    shortfall: 0,
  };
}

/** Re-read what the wallet can debit after each transfer, not the amount requested from the venue. */
export async function fundWalletUsdc(opts: { neededUsdc: number; walletUsdc: number; freeMarginUsdc: number }, io: {
  balances: () => Promise<{ usdc: number; usdg: number }>;
  convert?: (usdg: number) => Promise<unknown>;
  pull: (usdc: number) => Promise<{ pulled: number; sig: string }>;
  checkCurrent?: () => void;
}): Promise<{ pulled: number; sig?: string }> {
  const { neededUsdc, freeMarginUsdc } = opts;
  if (!Number.isFinite(neededUsdc) || neededUsdc <= 0) throw Error("Enter a valid USDC amount.");
  if (opts.walletUsdc >= neededUsdc) return { pulled: 0 };
  const before = await io.balances();
  io.checkCurrent?.();
  let usdc = before.usdc;
  if (usdc < neededUsdc && before.usdg >= 0.05 && io.convert) {
    const cents = Math.min(Math.floor(before.usdg * 100), Math.ceil((neededUsdc - usdc) * 100 - 1e-6) + 1);
    if (cents >= 5) {
      await io.convert(cents / 100);
      usdc = (await io.balances()).usdc;
      io.checkCurrent?.();
      if (usdc <= before.usdc) throw Error("Converted USDC is not yet available. Refresh your balance before buying.");
    }
  }
  if (usdc >= neededUsdc) return { pulled: 0 };
  const plan = computeMarginPullPlan({ neededUsdc, walletUsdc: usdc, freeMarginUsdc });
  if (!plan.ok || plan.pullUsdc <= 0) throw Error(`Insufficient USDC balance ($${plan.totalAvailable.toFixed(2)} available).`);
  const res = await io.pull(plan.pullUsdc);
  if ((await io.balances()).usdc < neededUsdc) throw Error("Margin withdrawal is not yet available. Refresh your balance before buying.");
  io.checkCurrent?.();
  return res;
}
