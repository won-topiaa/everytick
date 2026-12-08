/**
 * Kamino through Kamino's own public API (api.kamino.finance, no key): rates and sizes for the main lending
 * market and the Earn vaults, a wallet's positions, and unsigned transactions for every move.
 *
 * The API builds the transaction; we check who pays and which programs it calls, simulate it on chain, and only
 * then hand it to the wallet. Nothing is added to it.
 */
import "server-only";
import { lendingBalance } from "@/features/portfolio/account-value";
import { VersionedTransaction } from "@solana/web3.js";
import { rpc } from "../../../../lib/server/rpc";
import { ACTION_LABEL, amountText, fromSf, refuseLend, refuseLendTx, type EarnVault, type LendAccount, type LendBook, type LendBuilt, type LendPosition, type LendRequest, type LendReserve } from "@/features/earn/model/lend";

const API = "https://api.kamino.finance";
const UA = "everytick/1.0 (+https://everytick.xyz)";
export const KAMINO_MAIN = "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF";
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

async function call<T>(path: string, body?: unknown, ms = 10_000): Promise<T> {
  const r = await fetch(API + path, { method: body ? "POST" : "GET", cache: "no-store", signal: AbortSignal.timeout(ms), headers: { accept: "application/json", "user-agent": UA, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let j: unknown = null;
  try { j = JSON.parse(text); } catch { /* not json */ }
  if (!r.ok) throw new Error(String((j as { message?: unknown } | null)?.message || "Kamino answered " + r.status));
  return j as T;
}

/** A vault of a token the lending market does not list still names it: "wYLDS Allocator" → wYLDS. */
const tickerIn = (name: string) => name.split(/\s+/).find((w) => /^[a-z]{0,2}[A-Z0-9]{3,8}$/.test(w)) || "";

let book: LendBook | null = null, loading: Promise<LendBook> | null = null;
/** The lending market's assets and the Earn vaults worth showing, refreshed at most once a minute. */
export async function lendBook(): Promise<LendBook> {
  if (book && Date.now() - book.at < 60_000) return book;
  if (loading) return book || loading;
  loading = (async () => {
    const [res, vaults, metrics] = await Promise.all([
      call<Record<string, unknown>[]>(`/kamino-market/${KAMINO_MAIN}/reserves/metrics`),
      call<{ address: string; state: Record<string, unknown> }[]>("/kvaults/vaults").catch(() => []),
      call<{ result?: Record<string, unknown>[] } | Record<string, unknown>[]>("/kvaults/vaults/metrics").catch(() => []),
    ]);
    const reserves: LendReserve[] = res.map((r) => ({ kind: "reserve" as const, id: String(r.reserve), market: KAMINO_MAIN, symbol: String(r.liquidityToken || "?"), mint: String(r.liquidityTokenMint || ""), supplyApy: num(r.supplyApy), borrowApy: num(r.borrowApy), maxLtv: num(r.maxLtv), unitPriceUsd: num(r.totalSupply) > 0 ? num(r.totalSupplyUsd) / num(r.totalSupply) : undefined, suppliedUsd: num(r.totalSupplyUsd), borrowedUsd: num(r.totalBorrowUsd) }))
      .filter((r) => r.suppliedUsd >= 100_000).sort((a, b) => b.suppliedUsd - a.suppliedUsd);
    const symbolOf = new Map(reserves.map((r) => [r.mint, r.symbol]));
    const list = Array.isArray(metrics) ? metrics : metrics.result || [];
    const byVault = new Map(list.map((m) => [String(m.kvault), m]));
    const out: EarnVault[] = [];
    for (const v of vaults) {
      const m = byVault.get(v.address);
      if (!m) continue;
      const tvlUsd = num(m.tokensAvailableUsd) + num(m.tokensInvestedUsd);
      if (tvlUsd < 250_000) continue;
      const mint = String(v.state.tokenMint || "");
      out.push({ kind: "vault", id: v.address, name: String(v.state.name || "Vault").trim(), symbol: symbolOf.get(mint) || tickerIn(String(v.state.name || "")) || mint.slice(0, 4), mint, decimals: num(v.state.tokenMintDecimals), shareMint: String(v.state.sharesMint || ""), apy: num(m.apy), tvlUsd, holders: num(m.numberOfHolders), tokensPerShare: num(m.tokensPerShare) || 1, price: num(m.tokenPrice) });
    }
    out.sort((a, b) => b.tvlUsd - a.tvlUsd);
    book = { reserves, vaults: out.slice(0, 60), jup: [], jvaults: [], stake: [], hylo: [], at: Date.now() };
    return book;
  })().finally(() => { loading = null; });
  if (book) { void loading.catch(() => undefined); return book; }
  return loading;
}

/** Words for the refusals a person can do something about. */
function plain(message: string): string {
  if (/obligation does not exist/i.test(message)) return "Supply collateral to the market first: there is nothing to borrow against or withdraw yet.";
  if (/insufficient|not enough/i.test(message)) return "Not enough in the wallet for this.";
  return message.length > 180 ? message.slice(0, 180) + "…" : message;
}

/**
 * A deposit into a lending reserve, or a loan from one, as instructions rather than a finished transaction, for a
 * transaction that does something else as well (features/earn/server/combo.ts): { instructions, lutsByAddress } exactly as
 * Kamino sends them. A loan is prepared only for a wallet that already has a position in the market.
 */
export interface KaminoSet { instructions: unknown[]; lutsByAddress: Record<string, string[]> }
async function instructionSet(kind: "deposit" | "borrow", wallet: string, market: string, reserve: string, amount: string): Promise<KaminoSet> {
  const got = await call<{ instructions?: unknown; lutsByAddress?: unknown }>("/ktx/klend/" + kind + "-instructions", { wallet, market, reserve, amount });
  if (!Array.isArray(got?.instructions) || !got.instructions.length) throw new Error("Kamino did not return the " + kind + "'s instructions.");
  return { instructions: got.instructions, lutsByAddress: (got.lutsByAddress && typeof got.lutsByAddress === "object" ? got.lutsByAddress : {}) as Record<string, string[]> };
}
export const depositInstructions = (wallet: string, market: string, reserve: string, amount: string) => instructionSet("deposit", wallet, market, reserve, amount);
export const borrowInstructions = (wallet: string, market: string, reserve: string, amount: string) => instructionSet("borrow", wallet, market, reserve, amount);

/** The unsigned transaction for one move, checked and simulated. */
export async function lendBuild(r: LendRequest): Promise<LendBuilt> {
  const bad = refuseLend(r);
  if (bad) throw new Error(bad);
  const b = await lendBook();
  const reserve = r.kind === "reserve" ? b.reserves.find((x) => x.id === r.id) : null;
  const vault = r.kind === "vault" ? b.vaults.find((x) => x.id === r.id) : null;
  if (!reserve && !vault) throw new Error("That market is not on the list.");
  const amount = amountText(r.amount, vault ? vault.decimals : 9);
  if (amount === "0") throw new Error("That amount is too small.");
  let got: { transaction?: string };
  try {
    got = reserve
      ? await call(`/ktx/klend/${r.action}`, { wallet: r.wallet, market: reserve.market, reserve: reserve.id, amount })
      : await call(`/ktx/kvault/${r.action}`, { wallet: r.wallet, kvault: vault!.id, amount });
  } catch (e) { throw new Error(plain(String((e as Error).message))); }
  if (!got?.transaction) throw new Error("Kamino did not return a transaction.");
  const tx = VersionedTransaction.deserialize(Buffer.from(got.transaction, "base64"));
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  // a program can only be named among the static keys, never through a lookup table
  const refused = refuseLendTx(r.wallet, keys[0] || "", tx.message.header.numRequiredSignatures, tx.message.compiledInstructions.map((i) => keys[i.programIdIndex] || "?"));
  if (refused) throw new Error(refused);
  const sim = await rpc<{ value: { err: unknown; logs: string[] | null } }>("simulateTransaction", [got.transaction, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }], 8000).catch(() => null);
  if (sim?.value.err) {
    const logs = sim.value.logs || [];
    if (/insufficient (lamports|funds)/i.test(logs.join("\n"))) throw new Error("Not enough in the wallet for this and its network fee.");
    const line = [...logs].reverse().find((l) => /Error Message:/.test(l));
    if (r.action === "withdraw" && /already initialized|AccountNotInitialized/i.test(logs.join("\n"))) throw new Error("There is nothing of yours here to withdraw.");
    throw new Error(line ? "Kamino refused: " + line.replace(/^.*Error Message:\s*/, "") : "This would fail on chain.");
  }
  const what = reserve ? reserve.symbol : vault!.name;
  return { tx: got.transaction, summary: `${vault && r.action === "deposit" ? "Deposit" : ACTION_LABEL[r.action]} ${amount} ${reserve ? reserve.symbol : vault!.symbol}${vault ? " in " + what : ""}` };
}

const marketReserveCache = new Map<string, { at: number; reserves: LendReserve[] }>();

/** Fetches and caches reserves for any Kamino KLend market (Main, Altcoins, xStocks) for 60s. */
export async function fetchKaminoMarketReserves(market: string, minSuppliedUsd = 25_000): Promise<LendReserve[]> {
  const hit = marketReserveCache.get(market);
  if (hit && Date.now() - hit.at < 60_000) return hit.reserves;
  const res = await call<Record<string, unknown>[]>(`/kamino-market/${market}/reserves/metrics`);
  const reserves: LendReserve[] = res
    .map((r) => ({
      kind: "reserve" as const,
      id: String(r.reserve),
      market,
      symbol: String(r.liquidityToken || "?"),
      mint: String(r.liquidityTokenMint || ""),
      supplyApy: num(r.supplyApy),
      borrowApy: num(r.borrowApy),
      maxLtv: num(r.maxLtv),
      unitPriceUsd: num(r.totalSupply) > 0 ? num(r.totalSupplyUsd) / num(r.totalSupply) : undefined,
      suppliedUsd: num(r.totalSupplyUsd),
      borrowedUsd: num(r.totalBorrowUsd),
    }))
    .filter((r) => r.suppliedUsd >= minSuppliedUsd)
    .sort((a, b) => b.suppliedUsd - a.suppliedUsd);
  marketReserveCache.set(market, { at: Date.now(), reserves });
  return reserves;
}

export function readObligations(wallet: string, market = KAMINO_MAIN) {
  return call<Record<string, unknown>[]>(`/kamino-market/${market}/users/${wallet}/obligations`);
}

/** Direct obligations only. Vault receipts live in the owner's token accounts. */
export function obligationPositions(obligations: Record<string, unknown>[], reserves: LendReserve[]): LendAccount {
  const totals = lendingBalance(obligations);
  const positions: LendPosition[] = [];
  let ltv: number | null = null, liquidationLtv: number | null = null;
  for (const obligation of obligations) {
    const state = obligation.state as { deposits?: Record<string, unknown>[]; borrows?: Record<string, unknown>[] } | undefined;
    if (!Array.isArray(state?.deposits) || !Array.isArray(state?.borrows)) throw Error("Missing obligation positions");
    const stats = (obligation.refreshedStats || {}) as Record<string, unknown>;
    for (const side of ["supplied", "borrowed"] as const) {
      const supplied = side === "supplied";
      for (const item of (supplied ? state.deposits : state.borrows)) {
        const id = String(supplied ? item.depositReserve : item.borrowReserve);
        if (!id || id === "11111111111111111111111111111111") continue;
        const usd = fromSf(item.marketValueSf);
        const units = Number(supplied ? item.depositedAmount : item.borrowedAmountSf);
        if (!(usd > 0 || units > 0)) continue;
        const reserve = reserves.find(r => r.id === id);
        const amount = reserve?.unitPriceUsd && reserve.unitPriceUsd > 0 && usd > 0 ? usd / reserve.unitPriceUsd : null;
        positions.push({ kind: "reserve", id, side, symbol: reserve?.symbol ?? id.slice(0, 6),
          amount, usd, apy: reserve ? (supplied ? reserve.supplyApy : reserve.borrowApy) : null });
      }
    }
    if (stats.loanToValue != null) ltv = num(stats.loanToValue);
    if (stats.liquidationLtv != null) liquidationLtv = num(stats.liquidationLtv);
  }
  return { ...totals, positions, ltv, liquidationLtv };
}

export async function lendAccount(wallet: string): Promise<LendAccount> {
  const [book, obligations] = await Promise.all([lendBook(), readObligations(wallet)]);
  return obligationPositions(obligations, book.reserves);
}
