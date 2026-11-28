import type { EarnAccountSnapshot, LendBook, LendKind } from "../../earn/model/lend.ts";
import { SOL_MINT } from "./send.ts";
import { USDC } from "./pnl.ts";

export type TransferVenue = "wallet" | "margin" | "earn";
export type TransferAsset = "USDC" | "SOL";
export type TransferMode =
  | "margin-deposit"
  | "margin-withdraw"
  | "earn-supply"
  | "earn-withdraw"
  | "margin-to-earn"
  | "earn-to-margin";

export interface VenueMeta {
  id: TransferVenue;
  label: string;
  short: string;
  covers: string;
}

export const VENUE_ORDER: readonly TransferVenue[] = ["wallet", "margin", "earn"];

export const VENUE_META: Record<TransferVenue, VenueMeta> = {
  wallet: {
    id: "wallet",
    label: "Spot Wallet",
    short: "Spot",
    covers: "Shared across Spot, US Stocks, Jupiter/GMX Perps & Predict",
  },
  margin: {
    id: "margin",
    label: "Perps Margin",
    short: "Margin",
    covers: "Orderbook cross & isolated collateral (USDC & SOL)",
  },
  earn: {
    id: "earn",
    label: "Earn Yield",
    short: "Earn",
    covers: "Instant-liquidity yield across Kamino & Jupiter Earn",
  },
};

export interface EarnSupplyTarget {
  kind: "jup" | "reserve" | "vault";
  id: string;
  protocol: string;
  symbol: TransferAsset;
  apy: number;
  tvlUsd: number;
}

export interface EarnWithdrawTarget {
  kind: LendKind;
  id: string;
  protocol: string;
  symbol: TransferAsset;
  amount: number;
  usd: number;
  apy: number | null;
}

export interface TransferBalances {
  walletUsdc: number | null;
  walletSol: number | null;
  marginFreeUsdc: number | null;
  marginPostedSol: number | null;
  solPriceUsd: number | null;
}

export interface TransferPlan {
  from: TransferVenue;
  to: TransferVenue;
  asset: TransferAsset;
  mode: TransferMode;
  steps: 1 | 2;
  stepLabels: readonly [string] | readonly [string, string];
  maxAmount: number | null;
  targetApy: number | null;
  protocolLabel: string | null;
  earnSupply: EarnSupplyTarget | null;
  earnWithdraw: EarnWithdrawTarget | null;
}

const SOL_FEE_RESERVE = 0.002;
const MIN_LIQUID_TVL_USD = 25_000;

export function selectVenuePair(
  currentFrom: TransferVenue,
  currentTo: TransferVenue,
  side: "from" | "to",
  picked: TransferVenue,
): { from: TransferVenue; to: TransferVenue } {
  if (side === "from") {
    return picked === currentTo ? { from: picked, to: currentFrom } : { from: picked, to: currentTo };
  }
  return picked === currentFrom ? { from: currentTo, to: picked } : { from: currentFrom, to: picked };
}

export function flipVenuePair(from: TransferVenue, to: TransferVenue): { from: TransferVenue; to: TransferVenue } {
  return { from: to, to: from };
}

export function pickEarnSupplyTarget(book: LendBook | null | undefined, asset: TransferAsset): EarnSupplyTarget | null {
  if (!book) return null;
  const mint = asset === "SOL" ? SOL_MINT : USDC;
  const candidates: EarnSupplyTarget[] = [];

  for (const j of book.jup || []) {
    if (j.mint === mint && j.tvlUsd >= MIN_LIQUID_TVL_USD && Number.isFinite(j.apy) && j.apy > 0) {
      candidates.push({
        kind: "jup",
        id: j.id,
        protocol: "Jupiter Earn",
        symbol: asset,
        apy: j.apy,
        tvlUsd: j.tvlUsd,
      });
    }
  }

  for (const r of book.reserves || []) {
    if (r.mint === mint && r.suppliedUsd >= MIN_LIQUID_TVL_USD && Number.isFinite(r.supplyApy) && r.supplyApy > 0) {
      candidates.push({
        kind: "reserve",
        id: r.id,
        protocol: "Kamino",
        symbol: asset,
        apy: r.supplyApy,
        tvlUsd: r.suppliedUsd,
      });
    }
  }

  for (const v of book.vaults || []) {
    if (v.mint === mint && v.tvlUsd >= MIN_LIQUID_TVL_USD && Number.isFinite(v.apy) && v.apy > 0) {
      candidates.push({
        kind: "vault",
        id: v.id,
        protocol: "Kamino Vault",
        symbol: asset,
        apy: v.apy,
        tvlUsd: v.tvlUsd,
      });
    }
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => b.apy - a.apy || b.tvlUsd - a.tvlUsd);
  return candidates[0];
}

function protocolOfKind(kind: LendKind): string {
  if (kind === "jup") return "Jupiter Earn";
  if (kind === "jvault") return "Jupiter Vault";
  if (kind === "vault") return "Kamino Vault";
  if (kind === "stake") return "Liquid Stake";
  if (kind === "hylo") return "Hylo";
  return "Kamino";
}

export function pickEarnWithdrawTarget(
  account: EarnAccountSnapshot | null | undefined,
  book: LendBook | null | undefined,
  asset: TransferAsset,
): EarnWithdrawTarget | null {
  if (!account?.positions?.length) return null;
  const mint = asset === "SOL" ? SOL_MINT : USDC;
  const delayedIds = new Set(
    (book?.jvaults || [])
      .filter((v) => v.withdrawal === "queued" || v.delaySecs > 0)
      .map((v) => v.id),
  );

  const matches: EarnWithdrawTarget[] = [];
  for (const p of account.positions) {
    if (p.side === "borrowed") continue;
    if (p.kind === "stake" || p.kind === "hylo") continue;
    if (delayedIds.has(p.id)) continue;
    const rowMint =
      p.kind === "reserve"
        ? book?.reserves?.find((x) => x.id === p.id)?.mint
        : p.kind === "vault"
          ? book?.vaults?.find((x) => x.id === p.id)?.mint
          : p.kind === "jup"
            ? book?.jup?.find((x) => x.id === p.id)?.mint
            : p.kind === "jvault"
              ? book?.jvaults?.find((x) => x.id === p.id)?.mint
              : undefined;
    const sameAsset = rowMint ? rowMint === mint : p.symbol.toUpperCase() === asset;
    if (!sameAsset) continue;
    const amt = p.amount != null && p.amount > 0 ? p.amount : asset === "USDC" && p.usd > 0 ? p.usd : 0;
    if (!(amt > 0)) continue;
    matches.push({
      kind: p.kind,
      id: p.id,
      protocol: protocolOfKind(p.kind),
      symbol: asset,
      amount: amt,
      usd: p.usd,
      apy: p.apy,
    });
  }

  if (!matches.length) return null;
  matches.sort((a, b) => b.amount - a.amount);
  return matches[0];
}

export function floorTransferAmount(value: number, asset: TransferAsset): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const factor = asset === "SOL" ? 10_000 : 100;
  return Math.floor((value + 1e-9) * factor) / factor;
}

export function formatTransferPreset(maxAmount: number | null, pct: 25 | 50 | 75 | 100, asset: TransferAsset): string {
  if (maxAmount == null || !(maxAmount > 0)) return "";
  const raw = pct === 100 ? maxAmount : (maxAmount * pct) / 100;
  const floored = floorTransferAmount(raw, asset);
  if (!(floored > 0)) return "";
  const decimals = asset === "SOL" ? 4 : 2;
  const fixed = floored.toFixed(decimals);
  return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
}

export function resolveTransferPlan(opts: {
  from: TransferVenue;
  to: TransferVenue;
  asset: TransferAsset;
  balances: TransferBalances;
  book?: LendBook | null;
  earnAccount?: EarnAccountSnapshot | null;
}): TransferPlan {
  const from = opts.from;
  const to = opts.to === from ? (from === "wallet" ? "margin" : "wallet") : opts.to;
  const { asset, balances } = opts;
  const earnSupply = to === "earn" ? pickEarnSupplyTarget(opts.book, asset) : null;
  const earnWithdraw = from === "earn" ? pickEarnWithdrawTarget(opts.earnAccount, opts.book, asset) : null;

  const walletAvail =
    asset === "SOL"
      ? balances.walletSol != null
        ? floorTransferAmount(Math.max(0, balances.walletSol - SOL_FEE_RESERVE), "SOL")
        : null
      : balances.walletUsdc != null
        ? floorTransferAmount(Math.max(0, balances.walletUsdc), "USDC")
        : null;

  const marginAvail =
    asset === "SOL"
      ? balances.marginPostedSol != null
        ? floorTransferAmount(Math.max(0, balances.marginPostedSol), "SOL")
        : null
      : balances.marginFreeUsdc != null
        ? floorTransferAmount(Math.max(0, balances.marginFreeUsdc), "USDC")
        : null;

  const earnAvail = earnWithdraw ? floorTransferAmount(earnWithdraw.amount, asset) : opts.earnAccount ? 0 : null;

  if (from === "wallet" && to === "margin") {
    return {
      from,
      to,
      asset,
      mode: "margin-deposit",
      steps: 1,
      stepLabels: ["Move to Perps Margin"],
      maxAmount: walletAvail,
      targetApy: null,
      protocolLabel: "Cross Margin",
      earnSupply: null,
      earnWithdraw: null,
    };
  }

  if (from === "margin" && to === "wallet") {
    return {
      from,
      to,
      asset,
      mode: "margin-withdraw",
      steps: 1,
      stepLabels: ["Withdraw to Spot Wallet"],
      maxAmount: marginAvail,
      targetApy: null,
      protocolLabel: "Spot Wallet",
      earnSupply: null,
      earnWithdraw: null,
    };
  }

  if (from === "wallet" && to === "earn") {
    return {
      from,
      to,
      asset,
      mode: "earn-supply",
      steps: 1,
      stepLabels: [earnSupply ? `Supply to ${earnSupply.protocol}` : "Supply to Earn"],
      maxAmount: walletAvail,
      targetApy: earnSupply?.apy ?? null,
      protocolLabel: earnSupply?.protocol ?? null,
      earnSupply,
      earnWithdraw: null,
    };
  }

  if (from === "earn" && to === "wallet") {
    return {
      from,
      to,
      asset,
      mode: "earn-withdraw",
      steps: 1,
      stepLabels: [earnWithdraw ? `Withdraw from ${earnWithdraw.protocol}` : "Withdraw to Spot Wallet"],
      maxAmount: earnAvail,
      targetApy: earnWithdraw?.apy ?? null,
      protocolLabel: earnWithdraw?.protocol ?? null,
      earnSupply: null,
      earnWithdraw,
    };
  }

  if (from === "margin" && to === "earn") {
    return {
      from,
      to,
      asset,
      mode: "margin-to-earn",
      steps: 2,
      stepLabels: ["1. Withdraw Margin → Wallet", `2. Supply Wallet → ${earnSupply?.protocol || "Earn"}`],
      maxAmount: marginAvail,
      targetApy: earnSupply?.apy ?? null,
      protocolLabel: earnSupply?.protocol ?? null,
      earnSupply,
      earnWithdraw: null,
    };
  }

  return {
    from,
    to,
    asset,
    mode: "earn-to-margin",
    steps: 2,
    stepLabels: [`1. Withdraw ${earnWithdraw?.protocol || "Earn"} → Wallet`, "2. Deposit Wallet → Margin"],
    maxAmount: earnAvail,
    targetApy: null,
    protocolLabel: earnWithdraw?.protocol ?? "Cross Margin",
    earnSupply: null,
    earnWithdraw,
  };
}

export function transferProblem(amount: number, plan: TransferPlan, walletSol: number | null): string | null {
  if (!(amount > 0) || !Number.isFinite(amount)) return null;
  if (walletSol != null && walletSol < 0.0005) {
    return "Add a small amount of SOL for network fees";
  }
  if ((plan.to === "earn" || plan.mode === "margin-to-earn") && !plan.earnSupply) {
    return `Loading live ${plan.asset} yield route…`;
  }
  if ((plan.from === "earn" || plan.mode === "earn-to-margin") && !plan.earnWithdraw) {
    return `No supplied ${plan.asset} available to withdraw`;
  }
  if (plan.maxAmount != null && amount > plan.maxAmount + 1e-9) {
    return `Exceeds available ${plan.asset} (${plan.maxAmount})`;
  }
  return null;
}
