/**
 * Jupiter swap proxy with everytick's fee. Quote + build; the user's wallet signs the versioned tx and
 * /api/send broadcasts it.
 *
 * Fee model (SWAP_FEE_BPS, default 70 = 0.7%, features/fees/model.ts): always taken in SOL with a plain SystemProgram transfer to
 * the treasury inside the same transaction — before the swap on buys (from the SOL being spent), after
 * the swap on sells (from the SOL received, sized off the quote). No Jupiter referral account or token
 * accounts needed, works for every mint.
 */
import { reviewedSwap } from "../model/reviewed-swap";
import { normalizeDFlowQuote, pickBestQuote, type AggregatorId, type DFlowQuoteRaw, type QuoteCompareMeta } from "../model/meta-router";
import snapshot from "../model/router-venues.json";
import { validVenueLabel, matchesVenue, type RouteLeg } from "../model/routeview";
import { SWAP_FEE_BPS } from "../../fees/model";
import { AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { rpc } from "../../../lib/server/rpc";

import { jupHeaders, jupTradeFetch, JUP_HOST } from "./jupbudget";
import { pickTip, TIP_SWQOS, TIP_DUAL } from "../../perps/server/tips";
import { autoSlippageBps } from "./autoslip";
import { referrerFor } from "../../points/server/db";
/**
 * Swap routers in order: a self-hosted Jupiter (Metis, no rate limit) when JUP_SWAP_URLS lists one, then the
 * public lite API. Only the public one counts against the shared per-IP budget.
 */
function isJupHost(u: string) { try { const h = new URL(u).hostname; return h === "jup.ag" || h.endsWith(".jup.ag"); } catch { return false; } }
const ROUTERS = (process.env.JUP_SWAP_URLS || process.env.JUP_SWAP_URL || JUP_HOST + "/swap/v1").split(",").map((u) => u.trim().replace(/\/$/, "")).filter(Boolean);
if (!ROUTERS.some((u) => isJupHost(u))) ROUTERS.push(JUP_HOST + "/swap/v1");
const isPublic = (u: string) => isJupHost(u);
const down = new Map<string, number>();
async function router(path: string, init?: RequestInit, timeout = 8000): Promise<Response> {
  let last: Error | null = null;
  for (const base of ROUTERS) {
    if ((down.get(base) || 0) > Date.now()) continue;
    try {
      const r = isPublic(base)
        ? await jupTradeFetch(
            base + path,
            { method: init?.method, headers: init?.headers, body: typeof init?.body === "string" ? init.body : undefined },
            timeout,
          )
        : await fetch(base + path, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), ...jupHeaders(base) }, signal: AbortSignal.timeout(timeout) });
      if (r.status === 429) { last = new Error("quote busy, retrying"); continue; }
      if (r.status >= 500 && !isPublic(base)) { down.set(base, Date.now() + 5000); last = new Error("router " + r.status); continue; }
      return r;
    } catch (e) { if (!isPublic(base)) down.set(base, Date.now() + 5000); last = e as Error; }
  }
  throw last || new Error("no router");
}
const DFLOW_BASE = (process.env.DFLOW_API_URL || "https://a.quote-api.dflow.net").replace(/\/$/, "");
const dflowKey = () => (process.env.DFLOW_API_KEY || "").trim();
let dflowDownUntil = 0;

async function dflowQuote(inputMint: string, outputMint: string, amount: string, slippageBps: number): Promise<Quote | null> {
  const key = dflowKey();
  if (!key || Date.now() < dflowDownUntil) return null;
  const qs = new URLSearchParams({
    inputMint,
    outputMint,
    amount,
    slippageBps: String(slippageBps),
  });
  try {
    const r = await fetch(`${DFLOW_BASE}/quote?${qs.toString()}`, {
      headers: { accept: "application/json", "x-api-key": key },
      signal: AbortSignal.timeout(2200),
    });
    if (r.status >= 500 || r.status === 429) {
      dflowDownUntil = Date.now() + 8000;
      return null;
    }
    if (!r.ok) return null;
    const raw = (await r.json()) as DFlowQuoteRaw;
    return normalizeDFlowQuote(raw) as Quote | null;
  } catch {
    return null;
  }
}

async function dflowSwapInstructions(rawQuote: DFlowQuoteRaw, user: string, maxLamports: number): Promise<Response> {
  const key = dflowKey();
  if (!key) throw new Error("DFlow router key unavailable.");
  return fetch(`${DFLOW_BASE}/swap-instructions`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", "x-api-key": key },
    body: JSON.stringify({
      quoteResponse: rawQuote,
      userPublicKey: user,
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: maxLamports > 0 ? { autoMultiplier: 2 } : "auto",
    }),
    signal: AbortSignal.timeout(8000),
  });
}

type Catalogue = { venues: string[]; asOf: string };
let catalogue: Catalogue = snapshot;
let retryCatalogueAt = 0;
let loadingCatalogue: Promise<Catalogue> | null = null;
export async function swapVenues(): Promise<Catalogue> {
  if (loadingCatalogue) return loadingCatalogue;
  if (Date.now() < retryCatalogueAt) return catalogue;
  loadingCatalogue = (async () => {
    try {
      const response = await router("/program-id-to-label", undefined, 3500);
      if (!response.ok) throw new Error("Venue directory unavailable");
      const programs = await response.json();
      const venues = [...new Set(Object.values(programs).filter(validVenueLabel))].sort((a, b) => a.localeCompare(b, "en"));
      if (!venues.length) throw new Error("Empty venue directory");
      catalogue = { venues, asOf: new Date().toISOString().slice(0, 10) };
      retryCatalogueAt = Date.now() + 3600_000;
    } catch {
      retryCatalogueAt = Date.now() + 60_000;
    } finally {
      loadingCatalogue = null;
    }
    return catalogue;
  })();
  return loadingCatalogue;
}
export const SOL = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
export const USDG_MINT = "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH";
const STABLE_FEE_MINTS: Record<string, "USDC" | "USDT" | "USDG"> = {
  [USDC_MINT]: "USDC",
  [USDT_MINT]: "USDT",
  [USDG_MINT]: "USDG",
};
const TOKEN_PK = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022_PK = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA_PK = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const FEE_BPS = Math.max(0, Math.min(300, Number(process.env.SWAP_FEE_BPS ?? SWAP_FEE_BPS)));
export const TREASURY = process.env.SWAP_TREASURY_PUBKEY || process.env.EVERYTICK_BUILDER_PUBKEY || "";
const MIN_FEE_LAMPORTS = 10_000; // below this the transfer costs more than it earns
const MIN_FEE_USDC_ATOMS = 10_000n; // $0.01 minimum stablecoin swap fee

function tokenProgramFor(mint: string): PublicKey {
  return mint === USDG_MINT ? TOKEN_2022_PK : TOKEN_PK;
}
function splAta(owner: string, mint: string): PublicKey {
  const prog = tokenProgramFor(mint);
  return PublicKey.findProgramAddressSync(
    [new PublicKey(owner).toBuffer(), prog.toBuffer(), new PublicKey(mint).toBuffer()],
    ATA_PK,
  )[0];
}
function splTransferIx(source: PublicKey, dest: PublicKey, owner: PublicKey, amount: bigint, mint = USDC_MINT): TransactionInstruction {
  const data = Buffer.alloc(9);
  data[0] = 3;
  data.writeBigUInt64LE(amount, 1);
  return new TransactionInstruction({
    programId: tokenProgramFor(mint),
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: dest, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data,
  });
}
const treasuryAtaOk = new Map<string, { at: number; ok: boolean }>();
async function hasTreasuryTokenAta(mint: string): Promise<boolean> {
  if (!TREASURY) return false;
  const hit = treasuryAtaOk.get(mint);
  if (hit && Date.now() - hit.at < 60_000) return hit.ok;
  try {
    const ata = splAta(TREASURY, mint).toBase58();
    const res = await rpc<{ value: unknown | null }>("getAccountInfo", [ata, { encoding: "base64", commitment: "confirmed" }], 2500);
    const ok = res?.value != null;
    treasuryAtaOk.set(mint, { at: Date.now(), ok });
    return ok;
  } catch {
    return false;
  }
}

export interface Quote {
  inputMint: string; outputMint: string; inAmount: string; outAmount: string; otherAmountThreshold: string;
  slippageBps: number; priceImpactPct: string; swapUsdValue?: string; platformFee?: { amount: string; feeBps: number } | null;
  routePlan: RouteLeg[];
  contextSlot?: number; timeTaken?: number;
  /** meta-aggregator routing */
  aggregator?: AggregatorId;
  _dflow?: DFlowQuoteRaw;
  meta?: QuoteCompareMeta;
  /** ours */
  fee?: { bps: number; lamports: number; side: "buy" | "sell"; treasury: string; mint?: "SOL" | "USDC" | "USDT" | "USDG"; mintAddress?: string; atoms?: number } | null;
  auto?: { bps: number; volBps: number | null } | null;
  requested?: string;
}

export function feeOn(): boolean { return FEE_BPS > 0 && !!TREASURY; }
const feeEnabled = feeOn;
/** Share of our swap fee paid to the trader's referrer, in SOL, inside the same transaction (default 30%). */
export const REF_SHARE_BPS = Math.max(0, Math.min(8000, Number(process.env.REF_SHARE_BPS ?? 3000)));
const RENT_MIN = 890_880;
const refFunded = new Map<string, { ok: boolean; at: number }>();
/** A transfer below the rent minimum to an account that does not exist fails the whole swap: check first. */
async function canReceive(pubkey: string, lamports: number) {
  if (lamports >= RENT_MIN) return true;
  const c = refFunded.get(pubkey);
  if (c && Date.now() - c.at < 60_000) return c.ok;
  const ok = await rpc<{ value: number }>("getBalance", [pubkey, { commitment: "confirmed" }], 3000).then((r) => r.value >= RENT_MIN).catch(() => false);
  refFunded.set(pubkey, { ok, at: Date.now() });
  return ok;
}

// Quotes for the same route and size within 2.5 s are shared (every open ticket re-quotes on a timer).
const qcache = new Map<string, { at: number; p: Promise<Quote> }>();
function cachedQuote(qs: string): Promise<Quote> {
  const now = Date.now();
  const hit = qcache.get(qs);
  if (hit && now - hit.at < 2500) return hit.p;
  if (qcache.size > 500) for (const [k, v] of qcache) if (now - v.at > 2500) qcache.delete(k);
  const p = (async () => {
    const r = await router("/quote?" + qs);
    if (!r.ok) throw new Error("quote " + r.status + " " + (await r.text()).slice(0, 160));
    return (await r.json()) as Quote;
  })();
  qcache.set(qs, { at: now, p });
  p.catch(() => qcache.delete(qs));
  return p;
}

/** amount is the raw input amount the user typed (lamports for buys, token base units for sells). */
export async function quote(inputMint: string, outputMint: string, amount: string, slippageBps: number | "auto", maxAccounts?: number, opts?: { /** staking through a stake pool (features/earn/server/lend/stake.ts): no everytick fee */ noFee?: boolean; /** venues to route around, by Jupiter's label */ excludeDexes?: string[]; venue?: string; ticket?: boolean }): Promise<Quote> {
  const auto = slippageBps === "auto";
  const feeOn = () => !opts?.noFee && feeEnabled();
  if (auto) slippageBps = 50;
  const buy = inputMint === SOL, sell = outputMint === SOL;
  const stableBuySym = !buy && !sell ? STABLE_FEE_MINTS[inputMint] : undefined;
  const stableSellSym = !buy && !sell ? STABLE_FEE_MINTS[outputMint] : undefined;
  let swapAmount = BigInt(amount);
  let fee: Quote["fee"] = null;
  if (feeOn() && buy) {
    const f = (swapAmount * BigInt(FEE_BPS)) / 10_000n;
    if (f >= BigInt(MIN_FEE_LAMPORTS)) { fee = { bps: FEE_BPS, lamports: Number(f), side: "buy", treasury: TREASURY, mint: "SOL" }; swapAmount -= f; }
  } else if (feeOn() && stableBuySym && await hasTreasuryTokenAta(inputMint)) {
    const f = (swapAmount * BigInt(FEE_BPS)) / 10_000n;
    if (f >= MIN_FEE_USDC_ATOMS) { fee = { bps: FEE_BPS, lamports: 0, side: "buy", treasury: TREASURY, mint: stableBuySym, mintAddress: inputMint, atoms: Number(f) }; swapAmount -= f; }
  }
  const q = new URLSearchParams({ inputMint, outputMint, amount: swapAmount.toString(), slippageBps: String(slippageBps), swapMode: "ExactIn", restrictIntermediateTokens: "true" });
  if (maxAccounts) q.set("maxAccounts", String(maxAccounts));
  if (opts?.excludeDexes?.length) q.set("excludeDexes", opts.excludeDexes.join(","));
  if (opts?.venue) {
    if (!validVenueLabel(opts.venue)) throw new Error("Invalid venue");
    q.set("dexes", opts.venue);
  }
  if (opts?.ticket) q.set("instructionVersion", "V2");

  // Meta-Aggregate: race DFlow JIT/RFQ + Jupiter in parallel whenever route constraints allow, picking strictly higher outAmount.
  const canRaceDFlow = !opts?.ticket && !opts?.venue && !opts?.excludeDexes?.length && !maxAccounts && dflowKey().length > 0;
  const tQuote0 = Date.now();
  const jupJob = (async (): Promise<Quote> => {
    try { return await cachedQuote(q.toString()); }
    catch (e) {
      if (!opts?.ticket || !/quote (400|404|422) /.test(String(e))) throw e;
      q.delete("instructionVersion");
      return await cachedQuote(q.toString());
    }
  })();
  const dflowJob = canRaceDFlow
    ? dflowQuote(inputMint, outputMint, swapAmount.toString(), typeof slippageBps === "number" ? slippageBps : 50)
    : Promise.resolve<Quote | null>(null);

  const [jupRes, dfRes] = await Promise.allSettled([jupJob, dflowJob]);
  const jupVal = jupRes.status === "fulfilled" ? jupRes.value : null;
  const dfVal = dfRes.status === "fulfilled" ? dfRes.value : null;
  const winner = pickBestQuote({ jupiter: jupVal, dflow: dfVal }, Date.now() - tQuote0);
  if (!winner) {
    throw (jupRes.status === "rejected" ? jupRes.reason : new Error("No swap route available right now."));
  }
  const j = structuredClone(winner) as Quote;
  if (opts?.ticket && !auto) {
    const floor = BigInt(j.outAmount) * BigInt(10000 - j.slippageBps) / 10000n;
    if (BigInt(j.otherAmountThreshold) === floor + 1n) j.otherAmountThreshold = floor.toString();
  }
  if (opts?.venue && !matchesVenue(j.routePlan, opts.venue)) throw new Error("No route on the selected venue");
  if (feeOn() && sell) {
    const f = (BigInt(j.outAmount) * BigInt(FEE_BPS)) / 10_000n;
    if (f >= BigInt(MIN_FEE_LAMPORTS)) fee = { bps: FEE_BPS, lamports: Number(f), side: "sell", treasury: TREASURY, mint: "SOL" };
  } else if (feeOn() && stableSellSym && await hasTreasuryTokenAta(outputMint)) {
    const f = (BigInt(j.outAmount) * BigInt(FEE_BPS)) / 10_000n;
    if (f >= MIN_FEE_USDC_ATOMS) fee = { bps: FEE_BPS, lamports: 0, side: "sell", treasury: TREASURY, mint: stableSellSym, mintAddress: outputMint, atoms: Number(f) };
  }
  j.fee = fee;
  j.requested = amount;
  if (auto) {
    // re-derive the minimum received from the measured tolerance (Jupiter builds the swap from these fields)
    const mint = inputMint === SOL ? outputMint : inputMint;
    const a = autoSlippageBps(mint, Number(j.priceImpactPct) || 0);
    j.slippageBps = a.bps;
    j.otherAmountThreshold = ((BigInt(j.outAmount) * BigInt(10_000 - a.bps)) / 10_000n).toString();
    j.auto = a;
  }
  // Speculatively pre-warm blockhash in RAM while the trader reads the quote / clicks Buy.
  void recentBlockhashCached().catch(() => {});
  return j;
}

type JupIx = { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string };
const toIx = (ix: JupIx) => new TransactionInstruction({
  programId: new PublicKey(ix.programId),
  keys: ix.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })),
  data: Buffer.from(ix.data, "base64"),
});

const ALT_TTL_MS = 5 * 60_000;
const altCache = new Map<string, { at: number; acc: AddressLookupTableAccount }>();

export async function lookupTables(addresses: string[], forceFresh = false): Promise<AddressLookupTableAccount[]> {
  if (!addresses.length) return [];
  const now = Date.now();
  const missing: string[] = [];
  if (forceFresh) {
    missing.push(...addresses);
  } else {
    for (const a of addresses) {
      const hit = altCache.get(a);
      if (!hit || now - hit.at >= ALT_TTL_MS) missing.push(a);
    }
  }
  if (missing.length > 0) {
    const res = await rpc<{ value: ({ data: [string, string] } | null)[] }>("getMultipleAccounts", [missing, { encoding: "base64" }], 6000);
    res.value.forEach((raw, i) => {
      if (!raw) return;
      try {
        const addr = missing[i];
        const acc = new AddressLookupTableAccount({
          key: new PublicKey(addr),
          state: AddressLookupTableAccount.deserialize(Buffer.from(raw.data[0], "base64")),
        });
        if (altCache.size > 2000) altCache.clear();
        altCache.set(addr, { at: now, acc });
      } catch { /* skip malformed table */ }
    });
  }
  return addresses.map((a) => altCache.get(a)?.acc ?? null).filter(Boolean) as AddressLookupTableAccount[];
}

let bhCache: { at: number; val: { blockhash: string; lastValidBlockHeight: number } } | null = null;
let bhInflight: Promise<{ blockhash: string; lastValidBlockHeight: number }> | null = null;
async function recentBlockhashCached(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
  const now = Date.now();
  if (bhCache && now - bhCache.at < 2500) return bhCache.val;
  if (bhInflight) return bhInflight;
  bhInflight = rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 6000)
    .then((r) => {
      bhCache = { at: Date.now(), val: r.value };
      return r.value;
    })
    .finally(() => { bhInflight = null; });
  return bhInflight;
}

/**
 * A swap as the pieces Jupiter gives, for a transaction that does more than the swap (features/earn/server/combo.ts):
 * its compute-budget instructions apart, the swap itself in order, and the lookup tables it uses.
 */
export async function swapPieces(q: Quote, user: string): Promise<{ budget: JupIx[]; body: JupIx[]; tables: string[] }> {
  const { fee, requested, auto, aggregator, _dflow, meta, ...quoteResponse } = q;
  void fee; void requested; void auto; void aggregator; void _dflow; void meta;
  const body = { quoteResponse, userPublicKey: user, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 400_000, priorityLevel: "medium" } } };
  const r = await router("/swap-instructions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, 10000);
  if (!r.ok) throw new Error("swap " + r.status + " " + (await r.text()).slice(0, 160));
  const ins = await r.json() as { computeBudgetInstructions: JupIx[]; setupInstructions: JupIx[]; swapInstruction: JupIx; cleanupInstruction?: JupIx | null; otherInstructions?: JupIx[]; addressLookupTableAddresses: string[]; error?: string };
  if (ins.error) throw new Error(ins.error);
  return {
    budget: ins.computeBudgetInstructions || [],
    body: [...(ins.setupInstructions || []), ins.swapInstruction, ...(ins.cleanupInstruction ? [ins.cleanupInstruction] : []), ...(ins.otherInstructions || [])],
    tables: ins.addressLookupTableAddresses || [],
  };
}
export const toInstruction = (ix: JupIx) => toIx(ix);

export async function buildSwap(q: Quote, user: string, priority: "normal" | "fast" | "turbo", refCode = "", phoenix?: { instructions: TransactionInstruction[]; table: string }): Promise<{ swapTransaction: string; lastValidBlockHeight: number; feeLamports: number; refLamports: number; ticketConfirmation: boolean }> {
  const maxLamports = priority === "turbo" ? 5_000_000 : priority === "fast" ? 1_500_000 : 400_000;
  const { fee, requested, auto, aggregator, _dflow, meta, ...quoteResponse } = q;
  void requested; void auto; void meta;
  const isStableFee = !!(fee && fee.mint && fee.mint !== "SOL" && fee.atoms && fee.atoms > 0 && fee.treasury);
  const stableFeeMint = fee?.mintAddress || (fee?.mint === "USDT" ? USDT_MINT : fee?.mint === "USDG" ? USDG_MINT : USDC_MINT);
  const hasSolFee = !!(fee && fee.lamports > 0 && fee.treasury && (!fee.mint || fee.mint === "SOL"));
  let referrer: string | null = null, refLamports = 0;
  if (hasSolFee && REF_SHARE_BPS > 0) {
    try { referrer = referrerFor(user, refCode.replace(/[^a-z0-9]/gi, "").slice(0, 16)); } catch { referrer = null; }
    refLamports = referrer ? Math.floor((fee!.lamports * REF_SHARE_BPS) / 10_000) : 0;
  }
  // Run blockhash refresh and referrer rent check in parallel with router /swap-instructions.
  const bhPromise = recentBlockhashCached();
  const refCheckPromise = referrer && refLamports > 0 ? canReceive(referrer, refLamports) : Promise.resolve(false);

  const useDFlow = aggregator === "dflow" && !!_dflow && !phoenix;
  const body = {
    quoteResponse, userPublicKey: user, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true,
    prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports, priorityLevel: priority === "turbo" ? "veryHigh" : priority === "fast" ? "high" : "medium" } },
  };
  const r = useDFlow
    ? await dflowSwapInstructions(_dflow!, user, maxLamports)
    : await router("/swap-instructions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, 10000);
  if (!r.ok) {
    void bhPromise.catch(() => {});
    void refCheckPromise.catch(() => {});
    throw new Error("swap " + r.status + " " + (await r.text()).slice(0, 160));
  }
  const ins = await r.json() as {
    computeBudgetInstructions?: JupIx[];
    setupInstructions?: JupIx[];
    swapInstruction: JupIx;
    cleanupInstruction?: JupIx | null;
    cleanupInstructions?: JupIx[];
    otherInstructions?: JupIx[];
    addressLookupTableAddresses?: string[];
    error?: string;
  };
  if (ins.error || !ins.swapInstruction) {
    void bhPromise.catch(() => {});
    void refCheckPromise.catch(() => {});
    throw new Error(ins.error || "Swap instruction unavailable.");
  }

  const payer = new PublicKey(user);
  const cleanupIxs = [...(ins.cleanupInstruction ? [ins.cleanupInstruction] : []), ...(ins.cleanupInstructions || [])];
  const externalIxs = [...(ins.setupInstructions || []), ins.swapInstruction, ...cleanupIxs, ...(ins.otherInstructions || [])].map(toIx);
  // Strict non-custodial invariant: no external router instruction may ever require any signer other than the user's wallet.
  if (externalIxs.some((ix) => ix.keys.some((k) => k.isSigner && !k.pubkey.equals(payer)))) {
    throw new Error("Unexpected signer in swap route.");
  }
  if (phoenix && (!phoenix.instructions.length || phoenix.instructions.some((ix) => ix.keys.some((k) => k.isSigner && !k.pubkey.equals(payer)))))
    throw new Error("Unexpected signer in the swap deposit.");

  if (referrer && !(await refCheckPromise)) { referrer = null; refLamports = 0; }
  const treasuryKey = (hasSolFee || isStableFee) ? new PublicKey(fee!.treasury) : null;
  const feeIxs = (split: boolean): TransactionInstruction[] => {
    if (isStableFee) {
      return [splTransferIx(splAta(user, stableFeeMint), splAta(fee!.treasury, stableFeeMint), payer, BigInt(fee!.atoms!), stableFeeMint)];
    }
    if (!hasSolFee) return [];
    return split && referrer
      ? [SystemProgram.transfer({ fromPubkey: payer, toPubkey: treasuryKey!, lamports: fee!.lamports - refLamports }), SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(referrer), lamports: refLamports })]
      : [SystemProgram.transfer({ fromPubkey: payer, toPubkey: treasuryKey!, lamports: fee!.lamports })];
  };
  const tipIx = SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(pickTip()), lamports: priority === "turbo" ? TIP_DUAL : TIP_SWQOS });
  const assemble = (split: boolean, tip: boolean): TransactionInstruction[] => [
    ...(phoenix ? [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 200_000 })] : (ins.computeBudgetInstructions || []).map(toIx)),
    ...(fee?.side === "buy" ? feeIxs(split) : []),
    ...(ins.setupInstructions || []).map(toIx),
    toIx(ins.swapInstruction),
    ...cleanupIxs.map(toIx),
    ...(ins.otherInstructions || []).map(toIx),
    ...(fee?.side === "sell" ? feeIxs(split) : []),
    // stake-weighted delivery (Helius Sender): 0.000005 SOL on every swap, 0.0002 SOL dual route on Turbo
    ...(tip ? [tipIx] : []), ...(phoenix?.instructions || []),
  ];
  const tableAddrs = [...new Set([...(ins.addressLookupTableAddresses || []), ...(phoenix ? [phoenix.table] : [])])];
  let [alts, bh] = await Promise.all([lookupTables(tableAddrs), bhPromise]);
  const packWithAlts = (tables: AddressLookupTableAccount[]) => {
    const compile = (ixs: TransactionInstruction[]) =>
      new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: bh.blockhash, instructions: ixs }).compileToV0Message(tables));
    let outBytes: Uint8Array | null = null;
    let outPaid = refLamports;
    for (const [split, tip] of [[true, true], [true, false], [false, false]] as const) {
      try {
        const b = compile(assemble(split, tip)).serialize();
        if (b.length <= 1232) {
          outBytes = b;
          if (!split) outPaid = 0;
          break;
        }
      } catch { /* too large */ }
    }
    return { outBytes, outPaid };
  };
  let { outBytes: bytes, outPaid: paid } = packWithAlts(alts);
  if (!bytes && tableAddrs.length > 0) {
    alts = await lookupTables(tableAddrs, true);
    ({ outBytes: bytes, outPaid: paid } = packWithAlts(alts));
  }
  if (!bytes) throw new Error("This route is too large for one transaction. Try a smaller size.");
  if (phoenix) {
    const sim = await rpc<{ value: { err: unknown; logs?: string[] } }>("simulateTransaction", [Buffer.from(bytes).toString("base64"), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }], 10_000);
    if (sim?.value?.err !== null) {
      const log = [...(sim?.value?.logs || []), JSON.stringify(sim?.value?.err)].join(" ");
      if (/insufficient lamports|rent|AccountNotFound|Attempt to debit/i.test(log)) throw new Error("Keep more SOL in your wallet for network fees and token account rent.");
      if (/insufficient funds|InsufficientFunds/i.test(log)) throw new Error("Your wallet balance is too low for this swap and deposit.");
      if (/slippage|ExceededSlippage/i.test(log)) throw new Error("The price moved. Refresh the quote.");
      throw new Error("Phoenix could not verify both steps. Refresh the quote and try again.");
    }
  }
  return { swapTransaction: Buffer.from(bytes).toString("base64"), lastValidBlockHeight: bh.lastValidBlockHeight, feeLamports: fee?.lamports || 0, refLamports: paid, ticketConfirmation: !phoenix && !useDFlow && reviewedSwap(ins, q, user, maxLamports) };
}
