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
import snapshot from "../model/router-venues.json";
import { validVenueLabel, matchesVenue, type RouteLeg } from "../model/routeview";
import { SWAP_FEE_BPS } from "../../fees/model";
import { AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { rpc } from "../../../lib/server/rpc";

import { jupHeaders, jupTradeFetch, JUP_HOST } from "./jupbudget";
import { dflowEnabled, dflowQuote, dflowSwapInstructions, dflowVenues, normalizeDflowRoutePlan, type DflowRawQuote } from "./dflow";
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
type Catalogue = { venues: string[]; asOf: string };
let catalogue: Catalogue = snapshot;
let retryCatalogueAt = 0;
let loadingCatalogue: Promise<Catalogue> | null = null;
export async function swapVenues(): Promise<Catalogue> {
  if (loadingCatalogue) return loadingCatalogue;
  if (Date.now() < retryCatalogueAt) return catalogue;
  loadingCatalogue = (async () => {
    try {
      const [dflowList, jupRes] = await Promise.allSettled([
        dflowEnabled() ? dflowVenues(3500) : Promise.resolve([]),
        router("/program-id-to-label", undefined, 3500).then(async (r) => (r.ok ? Object.values(await r.json()) : [])),
      ]);
      const combined = [
        ...(dflowList.status === "fulfilled" ? dflowList.value : []),
        ...(jupRes.status === "fulfilled" ? jupRes.value : []),
      ];
      const venues = [...new Set(combined.filter(validVenueLabel))].sort((a, b) => a.localeCompare(b, "en"));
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
const TOKEN_PK = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PK = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const FEE_BPS = Math.max(0, Math.min(300, Number(process.env.SWAP_FEE_BPS ?? SWAP_FEE_BPS)));
export const TREASURY = process.env.SWAP_TREASURY_PUBKEY || process.env.EVERYTICK_BUILDER_PUBKEY || "";
const MIN_FEE_LAMPORTS = 10_000; // below this the transfer costs more than it earns
const MIN_FEE_USDC_ATOMS = 10_000n; // $0.01 minimum USDC swap fee

function splAta(owner: string, mint: string): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new PublicKey(owner).toBuffer(), TOKEN_PK.toBuffer(), new PublicKey(mint).toBuffer()],
    ATA_PK,
  )[0];
}
function splTransferIx(source: PublicKey, dest: PublicKey, owner: PublicKey, amount: bigint): TransactionInstruction {
  const data = Buffer.alloc(9);
  data[0] = 3;
  data.writeBigUInt64LE(amount, 1);
  return new TransactionInstruction({
    programId: TOKEN_PK,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: dest, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data,
  });
}
let treasuryUsdcOk: { at: number; ok: boolean } | null = null;
async function hasTreasuryUsdcAta(): Promise<boolean> {
  if (!TREASURY) return false;
  if (treasuryUsdcOk && Date.now() - treasuryUsdcOk.at < 60_000) return treasuryUsdcOk.ok;
  try {
    const ata = splAta(TREASURY, USDC_MINT).toBase58();
    const res = await rpc<{ value: unknown | null }>("getAccountInfo", [ata, { encoding: "base64", commitment: "confirmed" }], 2500);
    const ok = res?.value != null;
    treasuryUsdcOk = { at: Date.now(), ok };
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
  /** router backend that produced this quote */
  router?: "dflow" | "jupiter";
  /** exact upstream DFlow quoteResponse passed back to POST /swap-instructions */
  _dflowRaw?: DflowRawQuote;
  /** ours */
  fee?: { bps: number; lamports: number; side: "buy" | "sell"; treasury: string; mint?: "SOL" | "USDC"; atoms?: number } | null;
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
  const usdcBuy = !buy && !sell && inputMint === USDC_MINT;
  const usdcSell = !buy && !sell && outputMint === USDC_MINT;
  let swapAmount = BigInt(amount);
  let fee: Quote["fee"] = null;
  if (feeOn() && buy) {
    const f = (swapAmount * BigInt(FEE_BPS)) / 10_000n;
    if (f >= BigInt(MIN_FEE_LAMPORTS)) { fee = { bps: FEE_BPS, lamports: Number(f), side: "buy", treasury: TREASURY, mint: "SOL" }; swapAmount -= f; }
  } else if (feeOn() && usdcBuy && await hasTreasuryUsdcAta()) {
    const f = (swapAmount * BigInt(FEE_BPS)) / 10_000n;
    if (f >= MIN_FEE_USDC_ATOMS) { fee = { bps: FEE_BPS, lamports: 0, side: "buy", treasury: TREASURY, mint: "USDC", atoms: Number(f) }; swapAmount -= f; }
  }
  const q = new URLSearchParams({ inputMint, outputMint, amount: swapAmount.toString(), slippageBps: String(slippageBps), swapMode: "ExactIn", restrictIntermediateTokens: "true" });
  // a route with fewer accounts leaves room in the transaction for instructions other than the swap
  if (maxAccounts) q.set("maxAccounts", String(maxAccounts));
  if (opts?.excludeDexes?.length) q.set("excludeDexes", opts.excludeDexes.join(","));
  if (opts?.venue) {
    if (!validVenueLabel(opts.venue)) throw new Error("Invalid venue");
    q.set("dexes", opts.venue);
  }
  if (opts?.ticket) q.set("instructionVersion", "V2");
  let priced: Quote | null = null;
  const fetchJup = async (): Promise<Quote> => {
    try {
      return await cachedQuote(q.toString());
    } catch (e) {
      if (!opts?.ticket || !/quote (400|404|422) /.test(String(e))) throw e;
      q.delete("instructionVersion");
      return await cachedQuote(q.toString());
    }
  };
  if (dflowEnabled()) {
    const dfKey = "dflow:" + inputMint + ":" + outputMint + ":" + swapAmount.toString() + ":" + slippageBps + ":" + (maxAccounts || "") + ":" + (opts?.venue || "") + ":" + (opts?.excludeDexes?.join(",") || "");
    let dfPromise: Promise<Quote>;
    const hit = qcache.get(dfKey);
    if (hit && Date.now() - hit.at < 2500) {
      dfPromise = hit.p;
    } else {
      dfPromise = dflowQuote({
        inputMint,
        outputMint,
        amount: swapAmount.toString(),
        slippageBps: Number(slippageBps),
        maxAccounts,
        excludeDexes: opts?.excludeDexes,
        dexes: opts?.venue,
      }).then((raw): Quote => ({
        inputMint: raw.inputMint,
        outputMint: raw.outputMint,
        inAmount: raw.inAmount,
        outAmount: raw.outAmount,
        otherAmountThreshold: raw.otherAmountThreshold || raw.minOutAmount || raw.outAmount,
        slippageBps: raw.slippageBps,
        priceImpactPct: raw.priceImpactPct || "0",
        platformFee: raw.platformFee ?? null,
        routePlan: normalizeDflowRoutePlan(raw.routePlan),
        contextSlot: raw.contextSlot,
        router: "dflow",
        _dflowRaw: raw,
      }));
      qcache.set(dfKey, { at: Date.now(), p: dfPromise });
      dfPromise.catch(() => qcache.delete(dfKey));
    }
    // Best-Execution Multi-Router Race: compete DFlow JIT vs Jupiter Metis in parallel and pick strictly higher outAmount
    const [dfRes, jupRes] = await Promise.allSettled([dfPromise, fetchJup()]);
    const dfQ = dfRes.status === "fulfilled" ? dfRes.value : null;
    const jupQ = jupRes.status === "fulfilled" ? { ...jupRes.value, router: "jupiter" as const } : null;
    if (dfQ && jupQ) {
      const dfOut = BigInt(dfQ.outAmount || "0");
      const jupOut = BigInt(jupQ.outAmount || "0");
      priced = jupOut > dfOut ? jupQ : dfQ;
    } else {
      priced = dfQ || jupQ;
    }
    if (!priced) {
      throw (dfRes.status === "rejected" ? dfRes.reason : jupRes.status === "rejected" ? jupRes.reason : new Error("No swap quote available"));
    }
  } else {
    priced = await fetchJup();
  }
  const j = structuredClone(priced);
  if (opts?.ticket && !auto) {
    // Use whole output atoms when showing the lower bound carried by the V2 instruction.
    const floor = BigInt(j.outAmount) * BigInt(10000 - j.slippageBps) / 10000n;
    if (BigInt(j.otherAmountThreshold) === floor + 1n) j.otherAmountThreshold = floor.toString();
  }
  if (opts?.venue && !matchesVenue(j.routePlan, opts.venue)) throw new Error("No route on the selected venue");
  if (feeOn() && sell) {
    const f = (BigInt(j.outAmount) * BigInt(FEE_BPS)) / 10_000n;
    if (f >= BigInt(MIN_FEE_LAMPORTS)) fee = { bps: FEE_BPS, lamports: Number(f), side: "sell", treasury: TREASURY, mint: "SOL" };
  } else if (feeOn() && usdcSell && await hasTreasuryUsdcAta()) {
    const f = (BigInt(j.outAmount) * BigInt(FEE_BPS)) / 10_000n;
    if (f >= MIN_FEE_USDC_ATOMS) fee = { bps: FEE_BPS, lamports: 0, side: "sell", treasury: TREASURY, mint: "USDC", atoms: Number(f) };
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
  if (bhCache && now - bhCache.at < 1500) return bhCache.val;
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
  const { fee, requested, auto, router: routerKind, _dflowRaw, ...quoteResponse } = q;
  void fee; void requested; void auto;
  let ins: { computeBudgetInstructions: JupIx[]; setupInstructions: JupIx[]; swapInstruction: JupIx; cleanupInstruction?: JupIx | null; otherInstructions?: JupIx[]; addressLookupTableAddresses: string[]; error?: string };
  if (routerKind === "dflow" && _dflowRaw) {
    const dfQuote: DflowRawQuote = { ..._dflowRaw, slippageBps: q.slippageBps, otherAmountThreshold: q.otherAmountThreshold };
    ins = await dflowSwapInstructions(dfQuote, user, {
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 400_000, priorityLevel: "medium" } },
      timeoutMs: 10_000,
    });
  } else {
    const body = { quoteResponse, userPublicKey: user, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 400_000, priorityLevel: "medium" } } };
    const r = await router("/swap-instructions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, 10000);
    if (!r.ok) throw new Error("swap " + r.status + " " + (await r.text()).slice(0, 160));
    ins = await r.json();
    if (ins.error) throw new Error(ins.error);
  }
  return {
    budget: ins.computeBudgetInstructions || [],
    body: [...(ins.setupInstructions || []), ins.swapInstruction, ...(ins.cleanupInstruction ? [ins.cleanupInstruction] : []), ...(ins.otherInstructions || [])],
    tables: ins.addressLookupTableAddresses || [],
  };
}
export const toInstruction = (ix: JupIx) => toIx(ix);

export async function buildSwap(q: Quote, user: string, priority: "normal" | "fast" | "turbo", refCode = "", phoenix?: { instructions: TransactionInstruction[]; table: string }): Promise<{ swapTransaction: string; lastValidBlockHeight: number; feeLamports: number; refLamports: number; ticketConfirmation: boolean }> {
  const maxLamports = priority === "turbo" ? 5_000_000 : priority === "fast" ? 1_500_000 : 400_000;
  const { fee, requested, auto, router: routerKind, _dflowRaw, ...quoteResponse } = q;
  void requested; void auto;
  const prioFee = { priorityLevelWithMaxLamports: { maxLamports, priorityLevel: priority === "turbo" ? "veryHigh" : priority === "fast" ? "high" : "medium" } };
  let ins: { computeBudgetInstructions: JupIx[]; setupInstructions: JupIx[]; swapInstruction: JupIx; cleanupInstruction?: JupIx | null; otherInstructions?: JupIx[]; addressLookupTableAddresses: string[]; error?: string };
  if (routerKind === "dflow" && _dflowRaw) {
    const dfQuote: DflowRawQuote = { ..._dflowRaw, slippageBps: q.slippageBps, otherAmountThreshold: q.otherAmountThreshold };
    ins = await dflowSwapInstructions(dfQuote, user, {
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: prioFee,
      timeoutMs: 10_000,
    });
  } else {
    const body = {
      quoteResponse, userPublicKey: user, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: prioFee,
    };
    const r = await router("/swap-instructions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, 10000);
    if (!r.ok) throw new Error("swap " + r.status + " " + (await r.text()).slice(0, 160));
    ins = await r.json();
    if (ins.error) throw new Error(ins.error);
  }

  const payer = new PublicKey(user);
  if (phoenix && (!phoenix.instructions.length || [...phoenix.instructions, ...[...(ins.setupInstructions || []), ins.swapInstruction, ...(ins.cleanupInstruction ? [ins.cleanupInstruction] : []), ...(ins.otherInstructions || [])].map(toIx)].some(ix => ix.keys.some(k => k.isSigner && !k.pubkey.equals(payer)))))
    throw new Error("Unexpected signer in the swap deposit.");

  const hasSolFee = !!(fee && fee.lamports > 0 && fee.treasury && fee.mint !== "USDC");
  const hasUsdcFee = !!(fee && fee.mint === "USDC" && fee.atoms && fee.atoms > 0 && fee.treasury);
  // referral: part of our SOL swap fee goes straight to the referrer's wallet in this transaction
  let referrer: string | null = null, refLamports = 0;
  if (hasSolFee && REF_SHARE_BPS > 0) {
    try { referrer = referrerFor(user, refCode.replace(/[^a-z0-9]/gi, "").slice(0, 16)); } catch { referrer = null; }
    refLamports = referrer ? Math.floor((fee!.lamports * REF_SHARE_BPS) / 10_000) : 0;
    if (referrer && !(refLamports > 0 && await canReceive(referrer, refLamports))) { referrer = null; refLamports = 0; }
  }
  const treasuryKey = (hasSolFee || hasUsdcFee) ? new PublicKey(fee!.treasury) : null;
  const feeIxs = (split: boolean): TransactionInstruction[] => {
    if (hasUsdcFee) {
      return [splTransferIx(splAta(user, USDC_MINT), splAta(fee!.treasury, USDC_MINT), payer, BigInt(fee!.atoms!))];
    }
    if (!hasSolFee) return [];
    return split && referrer
      ? [SystemProgram.transfer({ fromPubkey: payer, toPubkey: treasuryKey!, lamports: fee!.lamports - refLamports }), SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(referrer), lamports: refLamports })]
      : [SystemProgram.transfer({ fromPubkey: payer, toPubkey: treasuryKey!, lamports: fee!.lamports })];
  };
  const tipIx = SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(pickTip()), lamports: priority === "turbo" ? TIP_DUAL : TIP_SWQOS });
  const assemble = (split: boolean, tip: boolean): TransactionInstruction[] => [
    ...(phoenix ? [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 200_000 })] : ins.computeBudgetInstructions.map(toIx)),
    ...(fee?.side === "buy" ? feeIxs(split) : []),
    ...ins.setupInstructions.map(toIx),
    toIx(ins.swapInstruction),
    ...(ins.cleanupInstruction ? [toIx(ins.cleanupInstruction)] : []),
    ...(ins.otherInstructions || []).map(toIx),
    ...(fee?.side === "sell" ? feeIxs(split) : []),
    // stake-weighted delivery (Helius Sender): 0.000005 SOL on every swap, 0.0002 SOL dual route on Turbo
    ...(tip ? [tipIx] : []), ...(phoenix?.instructions || []),
  ];
  const tableAddrs = [...new Set([...(ins.addressLookupTableAddresses || []), ...(phoenix ? [phoenix.table] : [])])];
  let [alts, bh] = await Promise.all([lookupTables(tableAddrs), recentBlockhashCached()]);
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
  return { swapTransaction: Buffer.from(bytes).toString("base64"), lastValidBlockHeight: bh.lastValidBlockHeight, feeLamports: fee?.lamports || 0, refLamports: paid, ticketConfirmation: !phoenix && reviewedSwap(ins, q, user, maxLamports) };
}
