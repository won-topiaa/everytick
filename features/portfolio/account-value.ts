export type LendingBalance = { suppliedUsd: number; borrowedUsd: number };

type Obligation = {
  refreshedStats?: { userTotalDeposit?: unknown; userTotalBorrow?: unknown };
  state?: { depositedValueSf?: unknown; borrowedAssetsMarketValueSf?: unknown };
};

function usdValue(value: unknown, scaled: unknown): number {
  if ((typeof value === "number" || typeof value === "string" && value.trim() !== "") && Number.isFinite(Number(value)) && Number(value) >= 0) return Number(value);
  if (typeof scaled === "string" && /^\d+$/.test(scaled)) {
    const n = Number(scaled) / 2 ** 60;
    if (Number.isFinite(n)) return n;
  }
  throw Error("Missing obligation valuation");
}

export function lendingBalance(obligations: Obligation[]): LendingBalance {
  if (!Array.isArray(obligations)) throw Error("Invalid obligations");
  return obligations.reduce((total, o) => ({
    suppliedUsd: total.suppliedUsd + usdValue(o.refreshedStats?.userTotalDeposit, o.state?.depositedValueSf),
    borrowedUsd: total.borrowedUsd + usdValue(o.refreshedStats?.userTotalBorrow, o.state?.borrowedAssetsMarketValueSf),
  }), { suppliedUsd: 0, borrowedUsd: 0 });
}

/** Wallet already includes liquid stake tokens and vault receipts. Only lending obligations sit outside it. */
export function trackedValue(wallet: number | null, phoenix: number | null, lending: LendingBalance | null) {
  if (wallet == null || phoenix == null || !lending) return null;
  const total = wallet + phoenix + lending.suppliedUsd - lending.borrowedUsd;
  return Number.isFinite(total) ? total : null;
}
