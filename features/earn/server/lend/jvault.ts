/**
 * Jupiter's curated vaults (jup.ag/earn) through the API that page itself uses (api.jup.ag/vault/v1): the list, and
 * an unsigned transaction for a deposit or a withdrawal. As everywhere in Earn, we check who pays and which programs
 * it calls and simulate it on chain before the wallet sees it, and add nothing to it.
 *
 * A withdrawal from these vaults waits (a cooldown, or a queue): the transaction asks for it, and the claim when it
 * is ready is made on jup.ag/earn, which the ticket says before anyone signs.
 */
import "server-only";
import { VersionedTransaction } from "@solana/web3.js";
import { rpc } from "../../../../lib/server/rpc";
import { baseUnits, JUP_VAULT_PROGRAMS, refuseLend, refuseLendTx, type JupVault, type LendBuilt, type LendRequest } from "@/features/earn/model/lend";

const API = "https://api.jup.ag/vault/v1";
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
/** the tokens these vaults take today; any other shows by its mint's first letters */
const SYMBOLS: Record<string, string> = { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC", Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT", So11111111111111111111111111111111111111112: "SOL", JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD: "JupUSD" };

type RawVault = {
  id: string; name: string; curatorName?: string; strategyType?: string; withdrawalType?: string; timelockDelaySecs?: number; depositCapUsd?: number; shareMint?: string; hidden?: boolean;
  listing?: { status?: string }; assets?: { mint: string; decimals: number }[];
  marketStats?: { headlineApy?: { value?: number | null }; estimatedNetApy?: number | null; sharePrice?: number; tvl?: { currentUsd?: number } };
};

const shareMints = new Map<string, string>();
let cache: { at: number; vaults: JupVault[]; raw: Map<string, RawVault> } | null = null, loading: Promise<JupVault[]> | null = null;
async function getJson<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(API + path, { method: body ? "POST" : "GET", cache: "no-store", signal: AbortSignal.timeout(30_000), headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let j: unknown = null;
  try { j = JSON.parse(text); } catch { /* not json */ }
  if (!r.ok) throw new Error(String((j as { message?: unknown } | null)?.message || "Jupiter's vaults answered " + r.status));
  return j as T;
}

/** The listed vaults, refreshed at most once a minute. A vault the page itself hides or has delisted is left out. */
export async function jupVaultBook(): Promise<JupVault[]> {
  if (cache && Date.now() - cache.at < 60_000) return cache.vaults;
  if (loading) return cache?.vaults || loading;
  loading = (async () => {
    const j = await getJson<{ vaultsByCategory?: Record<string, RawVault[]> }>("/vaults");
    const raw = new Map<string, RawVault>(), vaults: JupVault[] = [];
    const listed = Object.values(j.vaultsByCategory || {}).flat().filter((v) => v?.id && !v.hidden && (!v.listing?.status || v.listing.status === "listed") && v.assets?.length);
    // the list leaves out each vault's share token; a vault's own page has it, and it does not change
    await Promise.all(listed.map(async (v) => {
      if (v.shareMint) return;
      const known = shareMints.get(v.id);
      if (known) { v.shareMint = known; return; }
      const d = await getJson<RawVault>("/vaults/" + encodeURIComponent(v.id)).catch(() => null);
      if (d?.shareMint) { shareMints.set(v.id, d.shareMint); v.shareMint = d.shareMint; }
    }));
    for (const v of listed) {
      if (!v.shareMint || !v.assets) continue;
      const a = v.assets[0], ms = v.marketStats || {}, measured = ms.headlineApy?.value != null;
      raw.set(v.id, v);
      vaults.push({ kind: "jvault", id: v.id, name: v.name, curator: v.curatorName || "", strategy: v.strategyType || "", symbol: SYMBOLS[a.mint] || a.mint.slice(0, 4), mint: a.mint, decimals: num(a.decimals),
        apy: measured ? num(ms.headlineApy!.value) : num(ms.estimatedNetApy), measured, tvlUsd: num(ms.tvl?.currentUsd), capUsd: num(v.depositCapUsd), shareMint: v.shareMint,
        sharePrice: num(ms.sharePrice) || 1, withdrawal: v.withdrawalType || "", delaySecs: num(v.timelockDelaySecs) });
    }
    vaults.sort((a, b) => b.tvlUsd - a.tvlUsd);
    cache = { at: Date.now(), vaults, raw };
    return vaults;
  })().finally(() => { loading = null; });
  return cache?.vaults || loading;
}

const shareDecimals = new Map<string, number>();
async function decimalsOf(mint: string): Promise<number> {
  const had = shareDecimals.get(mint);
  if (had != null) return had;
  const r = await rpc<{ value: { decimals: number } }>("getTokenSupply", [mint], 6000);
  shareDecimals.set(mint, r.value.decimals);
  return r.value.decimals;
}

/**
 * Deposit: `amount` of the vault's token. Withdraw: `amount` of the vault's token, asked for as the shares worth it
 * at today's share price. Either way the least accepted is 0.5% under today's share price.
 */
export async function jupVaultBuild(r: LendRequest): Promise<LendBuilt> {
  const bad = refuseLend(r);
  if (bad) throw new Error(bad);
  const v = (await jupVaultBook()).find((x) => x.id === r.id);
  if (!v) throw new Error("That vault is not on the list.");
  const sd = await decimalsOf(v.shareMint);
  let body: Record<string, unknown>;
  if (r.action === "deposit") {
    const amount = baseUnits(r.amount, v.decimals);
    if (amount === "0") throw new Error("That amount is too small.");
    body = { signer: r.wallet, amount, min_shares_out: baseUnits((r.amount / v.sharePrice) * 0.995, sd), options: { compute_unit_limit: 400_000, transaction_version: "v0" } };
  } else {
    const shares = baseUnits(r.amount / v.sharePrice, sd);
    if (shares === "0") throw new Error("That amount is too small.");
    body = { signer: r.wallet, shares, min_out: baseUnits(r.amount * 0.995, v.decimals), options: { compute_unit_limit: 600_000, transaction_version: "v0" } };
  }
  let got: { transaction?: string; backend_submission_required?: boolean };
  try { got = await getJson(`/vaults/${encodeURIComponent(v.id)}/transactions/${r.action === "deposit" ? "deposit-direct" : "withdraw"}`, body); }
  catch (e) { throw new Error(String((e as Error).message).replace(/^.*simulation failed:?\s*/i, "This would fail on chain: ")); }
  if (!got?.transaction) throw new Error("Jupiter did not return a transaction.");
  if (got.backend_submission_required) throw new Error("This vault only takes this move through jup.ag/earn.");
  const tx = VersionedTransaction.deserialize(Buffer.from(got.transaction, "base64"));
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  const refused = refuseLendTx(r.wallet, keys[0] || "", tx.message.header.numRequiredSignatures, tx.message.compiledInstructions.map((i) => keys[i.programIdIndex] || "?"), JUP_VAULT_PROGRAMS);
  if (refused) throw new Error(refused);
  const sim = await rpc<{ value: { err: unknown; logs: string[] | null } }>("simulateTransaction", [got.transaction, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }], 8000).catch(() => null);
  if (sim?.value.err) {
    if (JSON.stringify(sim.value.err).includes("AccountNotFound")) throw new Error("This wallet has no SOL for the network fee.");
    const logs = (sim.value.logs || []).join("\n");
    if (/insufficient (lamports|funds)/i.test(logs)) throw new Error("Not enough in the wallet for this and its network fee.");
    const line = [...(sim.value.logs || [])].reverse().find((l) => /Error Message:/.test(l));
    throw new Error(line ? "The vault refused: " + line.replace(/^.*Error Message:\s*/, "") : "This would fail on chain.");
  }
  return { tx: got.transaction, summary: (r.action === "deposit" ? "Deposit " : "Withdrawal of ") + String(r.amount) + " " + v.symbol + (r.action === "deposit" ? " in " : " asked from ") + v.name };
}
