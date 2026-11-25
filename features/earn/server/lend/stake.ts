/**
 * Staking through liquid stake pools (features/earn/model/lend.ts STAKE_POOLS). Staking is buying the pool's token
 * with SOL and unstaking is selling it back, both through Jupiter's router, which reaches each pool's own deposit
 * and Sanctum's reserve at their exchange rates: the token is in the wallet at once and earns in SOL every epoch.
 * No everytick fee on either: the swap is built by the same builder as every swap, with the fee left out, and only
 * for these mints.
 *
 * Rates: DefiLlama's yield list (the pools' own reported staking yield, refreshed hourly there), read once an hour.
 * Prices: Jupiter's price list, once a minute.
 */
import "server-only";
import { buildSwap, quote, SOL } from "../../../spot/server/swap";
import { jupHeaders, jupTake, JUP_HOST } from "../../../spot/server/jupbudget";
import { baseUnits, refuseLend, STAKE_POOLS, type LendBuilt, type LendRequest, type StakePool } from "@/features/earn/model/lend";

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
let rates: { at: number; by: Map<string, { apy: number; tvl: number }> } | null = null;
let prices: { at: number; by: Map<string, number> } | null = null;
let decimals = new Map<string, number>();

async function readRates() {
  if (rates && Date.now() - rates.at < 3_600_000) return rates.by;
  try {
    const j = await fetch("https://yields.llama.fi/pools", { cache: "no-store", signal: AbortSignal.timeout(20_000) }).then((r) => r.json()) as { data?: { chain: string; project: string; symbol: string; apy: number | null; tvlUsd: number }[] };
    const by = new Map<string, { apy: number; tvl: number }>();
    for (const p of STAKE_POOLS) {
      // the pool's own entry: its project, on Solana, under its own symbol (not a lending market listing it)
      const hit = (j.data || []).filter((x) => x.chain === "Solana" && x.project === p.llama && x.symbol.toUpperCase() === p.symbol.toUpperCase()).sort((a, b) => b.tvlUsd - a.tvlUsd)[0];
      if (hit && num(hit.apy) > 0) by.set(p.mint, { apy: num(hit.apy) / 100, tvl: num(hit.tvlUsd) });
    }
    if (by.size) rates = { at: Date.now(), by };
  } catch { /* keep the last */ }
  return rates?.by || new Map();
}
async function readPrices() {
  if (prices && Date.now() - prices.at < 60_000) return prices.by;
  if (!jupTake("bg")) return prices?.by || new Map<string, number>();
  try {
    const url = JUP_HOST + "/price/v3?ids=" + STAKE_POOLS.map((p) => p.mint).join(",");
    const j = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(6000), headers: jupHeaders(url) }).then((r) => r.json()) as Record<string, { usdPrice?: number; decimals?: number }>;
    const by = new Map<string, number>();
    for (const p of STAKE_POOLS) { const v = num(j?.[p.mint]?.usdPrice); if (v > 0) by.set(p.mint, v); const d = j?.[p.mint]?.decimals; if (d != null) decimals.set(p.mint, num(d)); }
    if (by.size) prices = { at: Date.now(), by };
  } catch { /* keep the last */ }
  return prices?.by || new Map<string, number>();
}

/** The stake pools with their rates and sizes; a pool whose rate cannot be read is left out rather than shown at 0 %. */
export async function stakeBook(): Promise<StakePool[]> {
  const [r, p] = await Promise.all([readRates(), readPrices()]);
  return STAKE_POOLS.flatMap((s) => {
    const rate = r.get(s.mint);
    if (!rate) return [];
    return [{ kind: "stake" as const, id: s.mint, symbol: s.symbol, name: s.name, mint: s.mint, decimals: decimals.get(s.mint) ?? 9, apy: rate.apy, tvlUsd: rate.tvl, price: p.get(s.mint) || 0 }];
  }).sort((a, b) => b.tvlUsd - a.tvlUsd);
}

/** Stake (SOL → the pool's token) or unstake (back to SOL): the unsigned swap, with no everytick fee. */
export async function stakeBuild(r: LendRequest): Promise<LendBuilt & { out: string }> {
  const bad = refuseLend(r);
  if (bad) throw new Error(bad);
  const pool = STAKE_POOLS.find((p) => p.mint === r.id);
  if (!pool) throw new Error("That stake pool is not on the list.");
  const staking = r.action === "deposit";
  const amount = baseUnits(r.amount, staking ? 9 : decimals.get(pool.mint) ?? 9);
  if (amount === "0") throw new Error("That amount is too small.");
  // the swap's own price for these pools is their exchange rate: there is no everytick fee on staking
  const q = staking ? await quote(SOL, pool.mint, amount, 30, undefined, { noFee: true }) : await quote(pool.mint, SOL, amount, 30, undefined, { noFee: true });
  q.fee = null;
  const built = await buildSwap(q, r.wallet, "fast");
  const out = (Number(q.outAmount) / 10 ** (staking ? decimals.get(pool.mint) ?? 9 : 9)).toPrecision(6);
  return { tx: built.swapTransaction, out, summary: staking ? `Stake ${r.amount} SOL for about ${Number(out)} ${pool.symbol}` : `Unstake ${r.amount} ${pool.symbol} for about ${Number(out)} SOL` };
}
