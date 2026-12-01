/**
 * Pure deterministic math and program allowlists for local zero-hop Pump.fun & PumpSwap direct TX building.
 * Kept runtime-free so unit tests run in Node without RPC or SDK side-effects.
 */

export const PUMP_PROGRAM_ID = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
export const PUMPSWAP_PROGRAM_ID = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
export const TOKEN_PROGRAM_ID_STR = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID_STR = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ATA_PROGRAM_ID_STR = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const SYSTEM_PROGRAM_ID_STR = "11111111111111111111111111111111";
export const COMPUTE_BUDGET_PROGRAM_ID_STR = "ComputeBudget111111111111111111111111111111";

export const DIRECT_PUMP_ALLOWLIST = new Set([
  PUMP_PROGRAM_ID,
  PUMPSWAP_PROGRAM_ID,
  TOKEN_PROGRAM_ID_STR,
  TOKEN_2022_PROGRAM_ID_STR,
  ATA_PROGRAM_ID_STR,
  SYSTEM_PROGRAM_ID_STR,
  COMPUTE_BUDGET_PROGRAM_ID_STR,
]);

export const MIN_DIRECT_FEE_LAMPORTS = 10_000n;

/** Applies downside slippage tolerance in basis points (clamped to 10..2500 bps). */
export function applySlippageDown(amount: bigint, slippageBps: number): bigint {
  if (amount <= 0n) return 0n;
  const bps = BigInt(Math.max(10, Math.min(2500, Math.round(slippageBps))));
  return (amount * (10_000n - bps)) / 10_000n;
}

/** Computes Everytick SOL fee in lamports (returns 0n below dust threshold). */
export function computeDirectFeeLamports(solLamports: bigint, feeBps: number): bigint {
  if (solLamports <= 0n || feeBps <= 0) return 0n;
  const clamped = BigInt(Math.max(0, Math.min(300, Math.round(feeBps))));
  const fee = (solLamports * clamped) / 10_000n;
  return fee >= MIN_DIRECT_FEE_LAMPORTS ? fee : 0n;
}

/** Splits gross buy SOL lamports into net swap input + protocol fee. */
export function splitDirectBuyLamports(grossSolLamports: bigint, feeBps: number): { netLamports: bigint; feeLamports: bigint } {
  const feeLamports = computeDirectFeeLamports(grossSolLamports, feeBps);
  const netLamports = grossSolLamports > feeLamports ? grossSolLamports - feeLamports : grossSolLamports;
  return { netLamports, feeLamports: grossSolLamports > feeLamports ? feeLamports : 0n };
}
