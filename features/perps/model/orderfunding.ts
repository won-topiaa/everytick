import type { CollateralAsset } from "../server/collateral-assets";

/** Small SOL fee cushion kept in wallet (0.002 SOL ≈ 25+ Solana transactions). */
export const ORDER_SOL_KEEP = 0.002;

export interface FundingWallet {
  owner: string; phoenixUsdc: number; sol: number; solUsd: number | null;
  rows: { mint: string; amount: number; usd: number | null }[];
}

export function walletCollateral(asset: CollateralAsset, wallet: FundingWallet | null) {
  let units = 0, price = 0;
  if (asset.id === "USDC") {
    units = wallet?.phoenixUsdc ?? 0;
    price = 1;
  } else if (asset.id === "SOL" && wallet && wallet.sol > 0) {
    units = Math.max(0, wallet.sol - ORDER_SOL_KEEP);
    price = (wallet.solUsd ?? 0) / wallet.sol;
  } else {
    const token = wallet?.rows.find(row => row.mint === asset.id);
    if (token && token.amount > 0) { units = token.amount; price = (token.usd ?? 0) / units; }
  }
  const credit = price * (1 - asset.maxDiscountBps / 10_000);
  return { asset, credit, value: units * credit };
}

/** Round the proposed wallet debit up to a spendable unit. The relay simulates this exact amount. */
export function suggestedDeposit(shortfall: number, credit: number, decimals: number): string {
  if (!(shortfall > 0 && credit > 0)) return "";
  const units = Math.ceil(shortfall / credit * 10 ** decimals);
  if (!Number.isSafeInteger(units)) return "";
  return (units / 10 ** decimals).toFixed(decimals).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}
