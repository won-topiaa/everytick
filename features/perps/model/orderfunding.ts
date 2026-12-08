import type { CollateralAsset } from "../server/collateral-assets";

/** Small SOL fee cushion kept in wallet (0.002 SOL ≈ 25+ Solana transactions). */
export const ORDER_SOL_KEEP = 0.002;
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDG_MINT = "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH";

export interface FundingWallet {
  owner: string; phoenixUsdc: number; sol: number; solUsd: number | null;
  rows: { mint: string; amount: number; usd: number | null }[];
}

export function isUsdcCollateral(asset: { id?: string; symbol?: string } | string | null | undefined): boolean {
  if (!asset) return false;
  if (typeof asset === "string") return asset === "USDC" || asset === USDC_MINT;
  return asset.id === "USDC" || asset.symbol === "USDC" || asset.id === USDC_MINT;
}

export function isSolCollateral(asset: { id?: string; symbol?: string } | string | null | undefined): boolean {
  if (!asset) return false;
  if (typeof asset === "string") return asset === "SOL" || asset === SOL_MINT;
  return asset.id === "SOL" || asset.symbol === "SOL" || asset.id === SOL_MINT;
}

/**
 * Converts a UI token balance to exact atomic units without failing on IEEE-754 float tails
 * (e.g. `0.2526 - 0.002 === 0.25060000000000004` -> `250_600_000n`) or zero (`0n`).
 */
export function atomsOfUiAmount(amount: number, decimals: number): bigint {
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    return 0n;
  }
  const fixed = Math.max(0, amount).toFixed(decimals);
  const [whole = "0", frac = ""] = fixed.split(".");
  return BigInt(whole + frac.padEnd(decimals, "0").slice(0, decimals));
}

export function formatAtomsAmount(atoms: bigint, decimals: number): string {
  if (atoms <= 0n || !Number.isInteger(decimals) || decimals < 0) return "";
  if (decimals === 0) return atoms.toString();
  const raw = atoms.toString().padStart(decimals + 1, "0");
  const head = raw.slice(0, raw.length - decimals);
  const tail = raw.slice(raw.length - decimals).replace(/0+$/, "");
  return tail ? `${head}.${tail}` : head;
}

export function walletCollateral(asset: CollateralAsset, wallet: FundingWallet | null) {
  let units = 0, price = 0;
  if (isUsdcCollateral(asset)) {
    const usdcRow = wallet?.rows.find((row) => row.mint === USDC_MINT);
    units = Math.max(wallet?.phoenixUsdc ?? 0, usdcRow?.amount ?? 0);
    price = 1;
  } else if (isSolCollateral(asset) && wallet && wallet.sol > 0) {
    units = Math.max(0, wallet.sol - ORDER_SOL_KEEP);
    price = (wallet.solUsd ?? 0) / wallet.sol;
  } else {
    const token = wallet?.rows.find(row => row.mint === asset.id);
    if (token && token.amount > 0) { units = token.amount; price = (token.usd ?? 0) / units; }
  }
  const credit = price * (1 - asset.maxDiscountBps / 10_000);
  return { asset, credit, value: units * credit };
}

/**
 * Round the proposed wallet debit up to a spendable atomic unit, optionally clamped to `maxAtoms`
 * so a 100% Max order never exceeds the wallet's spendable balance by 1 rounding unit.
 */
export function suggestedDeposit(shortfall: number, credit: number, decimals: number, maxAtoms?: bigint | null): string {
  if (!(shortfall > 0 && credit > 0) || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return "";
  const rawUnits = Math.ceil((shortfall / credit) * 10 ** decimals - 1e-9);
  if (!Number.isSafeInteger(rawUnits) || rawUnits <= 0) return "";
  let atoms = BigInt(rawUnits);
  if (maxAtoms != null && maxAtoms > 0n && atoms > maxAtoms) atoms = maxAtoms;
  return formatAtomsAmount(atoms, decimals);
}
