/**
 * Lending and earning on Solana through protocols where the wallet signs every move: Kamino's lending market
 * (supply, borrow, repay, withdraw), Kamino's Earn vaults (deposit, withdraw), Jupiter Lend's Earn (deposit,
 * withdraw), Jupiter's curated vaults (deposit; withdraw after the vault's wait) and staking through liquid stake pools (stake: SOL for the pool's token; unstake: back to SOL).
 * Shared by server and browser; nothing here reaches the network.
 */
export type LendKind = "reserve" | "vault" | "jup" | "jvault" | "stake" | "hylo";
export type LendAction = "deposit" | "withdraw" | "borrow" | "repay";

/** One asset of the lending market: what suppliers earn and borrowers pay. Rates are fractions (0.05 = 5 %). */
export interface LendReserve { kind: "reserve"; id: string; market: string; symbol: string; mint: string; unitPriceUsd?: number; supplyApy: number; borrowApy: number; maxLtv: number; suppliedUsd: number; borrowedUsd: number }
/** One Earn vault: a managed pool of a single token, lent out across markets. */
export interface EarnVault { kind: "vault"; id: string; name: string; symbol: string; mint: string; decimals: number; shareMint: string; apy: number; tvlUsd: number; holders: number; tokensPerShare: number; price: number }
/** One Jupiter Lend Earn pool: a token lent out on Jupiter Lend, held as its jlToken. Rates are fractions. */
export interface JupEarn { kind: "jup"; id: string; symbol: string; mint: string; decimals: number; apy: number; supplyApy: number; rewardsApy: number; tvlUsd: number; price: number; shareMint: string; assetsPerShare: number }
/**
 * One of Jupiter's curated vaults (jup.ag/earn): a strategy run by an outside curator inside the vault contract's
 * limits. `apy` is the measured rate when the vault has the history for one, else the curator's target (`measured`
 * says which). A withdrawal waits: a cooldown of `delaySecs`, or a queue.
 */
export interface JupVault { kind: "jvault"; id: string; name: string; curator: string; strategy: string; symbol: string; mint: string; decimals: number; apy: number; measured: boolean; tvlUsd: number; capUsd: number; shareMint: string; sharePrice: number; withdrawal: string; delaySecs: number }
/** One liquid stake pool: SOL staked to validators, held as the pool's token, which grows in SOL every epoch. */
export interface StakePool { kind: "stake"; id: string; symbol: string; name: string; mint: string; decimals: number; apy: number; tvlUsd: number; price: number }
/**
 * One Hylo token (features/earn/model/hylo.ts), bought and sold for USDC at the protocol's own price:
 * - "dollar": hyUSD itself; "earn": eHYUSD, hyUSD in the earn pool (`apy`, `capUsd` the pool's size limit);
 * - "lever": a leverage token on `underlying` (`leverage` today, `cost` the borrow rate it pays a year, 0 for xSOL).
 * `price` is its value in dollars, `tvlUsd` the value of all of it.
 */
export interface HyloToken { kind: "hylo"; id: string; role: "dollar" | "earn" | "lever"; symbol: string; name: string; underlying: string; mint: string; decimals: number; price: number; leverage: number | null; apy: number | null; cost: number | null; tvlUsd: number; capUsd: number; paused: boolean }
export interface LendBook { reserves: LendReserve[]; vaults: EarnVault[]; jup: JupEarn[]; jvaults: JupVault[]; stake: StakePool[]; hylo: HyloToken[]; at: number }

export interface LendRequest { kind: LendKind; id: string; action: LendAction; amount: number; wallet: string }
export interface LendBuilt { tx: string; summary: string }
export interface LendPosition { kind: LendKind; id: string; symbol: string; side: "supplied" | "borrowed" | "vault"; amount: number | null; usd: number; apy: number | null }
export interface LendAccount { positions: LendPosition[]; suppliedUsd: number; borrowedUsd: number; ltv: number | null; liquidationLtv: number | null }

/** A null total has at least one unread source or unpriced holding. */
export interface EarnAccountSnapshot {
  owner: string;
  positions: LendPosition[];
  suppliedUsd: number | null;
  borrowedUsd: number | null;
  positionsComplete: boolean;
  unavailable: string[];
  ltv: number | null;
  liquidationLtv: number | null;
}

export const ACTIONS: Record<LendKind, LendAction[]> = { reserve: ["deposit", "withdraw", "borrow", "repay"], vault: ["deposit", "withdraw"], jup: ["deposit", "withdraw"], jvault: ["deposit", "withdraw"], stake: ["deposit", "withdraw"], hylo: ["deposit", "withdraw"] };
/** What the button says for a kind and an action: a stake pool is staked into and unstaked from. */
export function actionLabel(kind: LendKind, a: LendAction, role?: HyloToken["role"]): string {
  if (kind === "stake") return a === "deposit" ? "Stake" : "Unstake";
  if (kind === "hylo" && role !== "earn") return a === "deposit" ? "Buy" : "Sell";
  if (kind !== "reserve" && a === "deposit") return "Deposit";
  return ACTION_LABEL[a];
}
export const ACTION_LABEL: Record<LendAction, string> = { deposit: "Supply", withdraw: "Withdraw", borrow: "Borrow", repay: "Repay" };
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Why a request cannot be built, in words for the person asking; null when it can. */
export function refuseLend(r: LendRequest): string | null {
  if (!(r.kind in ACTIONS)) return "Pick a market or a vault.";
  if (!ACTIONS[r.kind].includes(r.action)) return "That is not something this " + (r.kind === "reserve" ? "market" : r.kind === "stake" ? "stake pool" : "vault") + " does.";
  if (!ADDRESS.test(r.id)) return "Pick a market or a vault.";
  if (!ADDRESS.test(r.wallet)) return "Connect a wallet first.";
  if (!(r.amount > 0) || !Number.isFinite(r.amount)) return "Enter an amount.";
  if (r.amount > 1e12) return "That amount is too large.";
  return null;
}
/** The amount the way the protocol's API wants it: plain decimals, no exponent, no trailing zeros. */
export function amountText(v: number, decimals = 9): string {
  const s = v.toFixed(Math.min(9, Math.max(0, decimals)));
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}
export const apyText = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? "—" : v === 0 ? "0%" : v < 0.0001 ? "<0.01%" : (v * 100).toFixed(v >= 1 ? 0 : 2) + "%");

const COMMON = ["11111111111111111111111111111111", "ComputeBudget111111111111111111111111111111", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "AddressLookupTab1e1111111111111111111111111"];
/** Jupiter's curated vaults. */
export const JUP_VAULT_PROGRAMS = ["JUPVau1tSdENvv7KCwFY6Geer1a442q9mAfmaRXm83g"];
/** How long a curated vault's withdrawal waits, in words. */
export function waitWords(v: { withdrawal: string; delaySecs: number }): string {
  if (v.withdrawal === "queued") return "joins the vault's queue and is paid as the curator frees the money";
  if (v.delaySecs > 0) { const h = Math.round(v.delaySecs / 3600); return "waits " + (h >= 24 && h % 24 === 0 ? h / 24 + (h === 24 ? " day" : " days") : h + (h === 1 ? " hour" : " hours")) + " before it can be claimed"; }
  return "is paid at once";
}
/** Jupiter Lend: Earn, and Earn's rewards. */
export const JUP_LEND_PROGRAMS = ["jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9", "jup7TthsMgcR9Y3L277b8Eo9uboVSmu1utkuXHNUKar"];
/** Kamino Lend, Kamino Vaults and Kamino Farms (vault deposits are staked in a farm for their rewards). */
export const KAMINO_PROGRAMS = ["KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD", "KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd", "FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr"];
/**
 * A transaction the protocol's API built is only handed to the wallet when the wallet pays for it, nobody else
 * has to sign, and every program it calls is one we expect.
 */
export function refuseLendTx(wallet: string, feePayer: string, signers: number, programs: string[], expect: string[] = KAMINO_PROGRAMS): string | null {
  if (feePayer !== wallet) return "The transaction is not paid by this wallet.";
  if (signers !== 1) return "The transaction needs a signature that is not yours.";
  if (!programs.length) return "The transaction is empty.";
  const ok = new Set([...COMMON, ...expect]);
  const odd = programs.find((p) => !ok.has(p));
  return odd ? "The transaction calls a program we do not expect (" + odd.slice(0, 8) + "…)." : null;
}
/** Kamino stores money values as fixed point with 60 fractional bits. */
export const fromSf = (v: unknown) => { try { return Number(BigInt(String(v ?? "0").split(".")[0]) / (1n << 30n)) / 2 ** 30; } catch { return 0; } };

/**
 * The liquid stake pools offered, with the name DefiLlama's yield list files each under (where the rate comes from).
 * Each mint was checked against Jupiter's token list (tagged "lst"). Staking buys the pool's token with SOL through
 * Jupiter's router, which reaches the pool's own deposit at its exchange rate; unstaking sells it back for SOL.
 */
export const STAKE_POOLS: { mint: string; symbol: string; name: string; llama: string }[] = [
  { mint: "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v", symbol: "JupSOL", name: "Jupiter", llama: "jupiter-staked-sol" },
  { mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", symbol: "JitoSOL", name: "Jito", llama: "jito-liquid-staking" },
  { mint: "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm", symbol: "INF", name: "Sanctum Infinity", llama: "sanctum-infinity" },
  { mint: "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", symbol: "mSOL", name: "Marinade", llama: "marinade-liquid-staking" },
  { mint: "Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ", symbol: "dSOL", name: "Drift", llama: "drift-staked-sol" },
  { mint: "he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A", symbol: "hSOL", name: "Helius", llama: "helius-staked-sol" },
  { mint: "BNso1VUJnh4zcfpZa6986Ea66P6TCp59hvtNJ8b1X85", symbol: "BNSOL", name: "Binance", llama: "binance-staked-sol" },
  { mint: "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", symbol: "bSOL", name: "BlazeStake", llama: "blazestake" },
  { mint: "pSo1f9nQXWgXibFtKf7NWYxb5enAM4qfP6UJSiXRQfL", symbol: "PSOL", name: "Phantom", llama: "phantom-sol" },
  { mint: "Bybit2vBJGhPF52GBdNaQfUJ6ZpThSgHBobjWZpLPb4B", symbol: "bbSOL", name: "Bybit", llama: "bybit-staked-sol" },
  { mint: "7Q2afV64in6N6SeZsAAB81TJzwDoD6zpqmHkzi9Dcavn", symbol: "JSOL", name: "JPool", llama: "jpool" },
  { mint: "vSoLxydx6akxyMD9XEcPvGYNGq6Nn66oqVb3UkGkei7", symbol: "vSOL", name: "The Vault", llama: "the-vault-liquid-staking" },
];
export const isStakeMint = (m: string) => STAKE_POOLS.some((p) => p.mint === m);
/** A Jupiter Lend rate comes in basis points as text ("378" = 3.78 %). */
export const bpsRate = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n / 10_000 : 0; };
/** Base units of a decimal amount, as text, without floating-point drift ("1.5", 6 → "1500000"). */
export function baseUnits(v: number, decimals: number): string {
  const [w, f = ""] = amountText(v, decimals).split(".");
  return (BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0")).toString();
}
