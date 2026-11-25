/**
 * Jupiter Lend's Earn through Jupiter's Lend API (/lend/v1/earn): the pools and their rates, and an unsigned
 * transaction for each deposit or withdrawal. As with Kamino, we check who pays and which programs it calls and
 * simulate it on chain before the wallet sees it. Nothing is added to it.
 *
 * Positions are the jlTokens in the wallet, read by features/earn/server/lend/all.ts with everything else it holds.
 */
import "server-only";
import { VersionedTransaction } from "@solana/web3.js";
import { rpc } from "../../../../lib/server/rpc";
import { jupHeaders, JUP_HOST } from "../../../spot/server/jupbudget";
import { baseUnits, bpsRate, JUP_LEND_PROGRAMS, refuseLend, refuseLendTx, type JupEarn, type LendBuilt, type LendRequest } from "@/features/earn/model/lend";

const API = JUP_HOST + "/lend/v1/earn";
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

async function call<T>(path: string, body?: unknown, ms = 10_000): Promise<T> {
  const url = API + path;
  const r = await fetch(url, { method: body ? "POST" : "GET", cache: "no-store", signal: AbortSignal.timeout(ms), headers: { accept: "application/json", ...jupHeaders(url), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let j: unknown = null;
  try { j = JSON.parse(text); } catch { /* not json */ }
  if (!r.ok) throw new Error(String((j as { error?: unknown; message?: unknown } | null)?.error || (j as { message?: unknown } | null)?.message || "Jupiter Lend answered " + r.status));
  return j as T;
}

type RawToken = { address: string; decimals: number; assetAddress: string; asset?: { symbol?: string; decimals?: number; price?: string }; totalAssets?: string; totalSupply?: string; convertToAssets?: string; supplyRate?: string; rewardsRate?: string; totalRate?: string };

let cache: { at: number; pools: JupEarn[] } | null = null, loading: Promise<JupEarn[]> | null = null;
/** Jupiter Lend's Earn pools, refreshed at most once a minute. */
export async function jupEarnBook(): Promise<JupEarn[]> {
  if (cache && Date.now() - cache.at < 60_000) return cache.pools;
  if (loading) return cache?.pools || loading;
  loading = (async () => {
    const raw = await call<RawToken[]>("/tokens");
    const pools: JupEarn[] = (Array.isArray(raw) ? raw : []).flatMap((t) => {
      const dec = num(t.asset?.decimals ?? t.decimals), price = num(t.asset?.price);
      if (!t.address || !t.assetAddress || !(dec >= 0)) return [];
      // convertToAssets: underlying base units for one whole jlToken, in the underlying's decimals
      const perShare = num(t.convertToAssets) / 10 ** dec;
      return [{ kind: "jup" as const, id: t.address, symbol: String(t.asset?.symbol || "?").replace(/^WSOL$/, "SOL"), mint: t.assetAddress, decimals: dec,
        apy: bpsRate(t.totalRate), supplyApy: bpsRate(t.supplyRate), rewardsApy: bpsRate(t.rewardsRate),
        tvlUsd: (num(t.totalAssets) / 10 ** dec) * price, price, shareMint: t.address, assetsPerShare: perShare > 0 ? perShare : 1 }];
    }).sort((a, b) => b.tvlUsd - a.tvlUsd);
    cache = { at: Date.now(), pools };
    return pools;
  })().finally(() => { loading = null; });
  return cache?.pools || loading;
}

/** The unsigned transaction for one deposit or withdrawal, checked and simulated. */
export async function jupEarnBuild(r: LendRequest): Promise<LendBuilt> {
  const bad = refuseLend(r);
  if (bad) throw new Error(bad);
  const pool = (await jupEarnBook()).find((p) => p.id === r.id);
  if (!pool) throw new Error("That pool is not on the list.");
  const amount = baseUnits(r.amount, pool.decimals);
  if (amount === "0") throw new Error("That amount is too small.");
  const got = await call<{ transaction?: string }>(r.action === "deposit" ? "/deposit" : "/withdraw", { asset: pool.mint, amount, signer: r.wallet });
  if (!got?.transaction) throw new Error("Jupiter Lend did not return a transaction.");
  const tx = VersionedTransaction.deserialize(Buffer.from(got.transaction, "base64"));
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  const refused = refuseLendTx(r.wallet, keys[0] || "", tx.message.header.numRequiredSignatures, tx.message.compiledInstructions.map((i) => keys[i.programIdIndex] || "?"), JUP_LEND_PROGRAMS);
  if (refused) throw new Error(refused);
  const sim = await rpc<{ value: { err: unknown; logs: string[] | null } }>("simulateTransaction", [got.transaction, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }], 8000).catch(() => null);
  if (sim?.value.err) {
    if (JSON.stringify(sim.value.err).includes("AccountNotFound")) throw new Error("This wallet has no SOL for the network fee.");
    const logs = (sim.value.logs || []).join("\n");
    if (/insufficient (lamports|funds)/i.test(logs)) throw new Error("Not enough in the wallet for this and its network fee.");
    if (r.action === "withdraw" && /insufficient|AccountNotInitialized|could not find/i.test(logs)) throw new Error("There is not that much of yours here to withdraw.");
    const line = [...(sim.value.logs || [])].reverse().find((l) => /Error Message:/.test(l));
    throw new Error(line ? "Jupiter Lend refused: " + line.replace(/^.*Error Message:\s*/, "") : "This would fail on chain.");
  }
  return { tx: got.transaction, summary: (r.action === "deposit" ? "Deposit " : "Withdraw ") + String(r.amount) + " " + pool.symbol + (r.action === "deposit" ? " in" : " from") + " Jupiter Lend" };
}
