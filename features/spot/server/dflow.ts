/**
 * DFlow Swap / Trade API client (`https://quote-api.dflow.net`).
 *
 * Provides high-throughput Imperative Swap quotes & instruction bundles backed by 47 Solana DEX venues
 * plus DFlow JIT Market Makers and built-in MEV protection — serving both 1x Spot swaps and 1-TX
 * Prime atomic flash-loan legs (Kamino · Jupiter Lend · Save · 0.xyz) without public Jupiter 429s.
 *
 * Security: API key is read strictly from `process.env.DFLOW_API_KEY` (never hardcoded or logged).
 */
import type { RouteLeg } from "../model/routeview";

const DFLOW_HOST = (process.env.DFLOW_API_URL || "https://quote-api.dflow.net").replace(/\/$/, "");
const dflowKey = () => (process.env.DFLOW_API_KEY || "").trim();

export function dflowEnabled(): boolean {
  return dflowKey().length > 0;
}

export interface DflowRawLeg {
  venue?: string;
  marketKey?: string;
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  inputMintDecimals?: number;
  outputMintDecimals?: number;
  data?: string;
}

export interface DflowRawQuote {
  inputMint: string;
  inAmount: string;
  outputMint: string;
  outAmount: string;
  otherAmountThreshold: string;
  minOutAmount?: string;
  slippageBps: number;
  priceImpactPct: string;
  platformFee?: { amount: string; feeBps: number } | null;
  routePlan: DflowRawLeg[];
  contextSlot?: number;
  simulatedComputeUnits?: number;
  requestId?: string;
  forJitoBundle?: boolean;
}

export interface DflowIx {
  programId: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: string;
}

export interface DflowSwapInstructions {
  computeBudgetInstructions: DflowIx[];
  setupInstructions: DflowIx[];
  swapInstruction: DflowIx;
  cleanupInstruction?: DflowIx | null;
  otherInstructions?: DflowIx[];
  addressLookupTableAddresses: string[];
  error?: string;
}

let downUntil = 0;
const stats = { ok: 0, err: 0, lastMs: 0, lastAt: 0 };

export function dflowStatus() {
  return {
    enabled: dflowEnabled(),
    paused: Date.now() < downUntil,
    ...stats,
  };
}

function headers(extra?: Record<string, string>): Record<string, string> {
  const key = dflowKey();
  return {
    accept: "application/json",
    ...(key ? { "x-api-key": key } : {}),
    ...extra,
  };
}

/** Normalizes DFlow's `routePlan` items into Everytick's canonical `RouteLeg[]` shape. */
export function normalizeDflowRoutePlan(legs: readonly DflowRawLeg[] | undefined): RouteLeg[] {
  if (!Array.isArray(legs) || !legs.length) return [];
  return legs.map((leg) => ({
    swapInfo: {
      label: leg.venue || "DFlow",
      inputMint: leg.inputMint,
      outputMint: leg.outputMint,
      ...(leg.marketKey ? { ammKey: leg.marketKey } : {}),
    },
    percent: 100,
  }));
}

export async function dflowQuote(opts: {
  inputMint: string;
  outputMint: string;
  amount: string;
  slippageBps: number;
  maxAccounts?: number;
  excludeDexes?: string[];
  dexes?: string;
  onlyDirectRoutes?: boolean;
  timeoutMs?: number;
}): Promise<DflowRawQuote> {
  if (!dflowEnabled()) throw new Error("dflow disabled");
  if (Date.now() < downUntil) throw new Error("dflow cooling down");
  const q = new URLSearchParams({
    inputMint: opts.inputMint,
    outputMint: opts.outputMint,
    amount: opts.amount,
    slippageBps: String(opts.slippageBps),
  });
  if (opts.maxAccounts) q.set("maxAccounts", String(opts.maxAccounts));
  if (opts.onlyDirectRoutes) q.set("onlyDirectRoutes", "true");
  if (opts.excludeDexes?.length) q.set("excludeDexes", opts.excludeDexes.join(","));
  if (opts.dexes) q.set("dexes", opts.dexes);

  const t0 = Date.now();
  try {
    const r = await fetch(`${DFLOW_HOST}/quote?${q.toString()}`, {
      cache: "no-store",
      headers: headers(),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 4500),
    });
    stats.lastMs = Date.now() - t0;
    stats.lastAt = Date.now();
    if (r.status === 429 || r.status >= 500) {
      stats.err += 1;
      downUntil = Date.now() + (r.status === 429 ? 10_000 : 5_000);
      throw new Error("dflow " + r.status);
    }
    if (!r.ok) {
      stats.err += 1;
      throw new Error("dflow " + r.status + " " + (await r.text()).slice(0, 140));
    }
    const j = (await r.json()) as DflowRawQuote;
    if (!j?.outAmount || !j.inputMint || !j.outputMint) {
      stats.err += 1;
      throw new Error("dflow malformed quote");
    }
    stats.ok += 1;
    return j;
  } catch (e) {
    if (Date.now() - t0 >= (opts.timeoutMs ?? 4500)) {
      stats.err += 1;
      downUntil = Date.now() + 5_000;
    }
    throw e;
  }
}

export async function dflowSwapInstructions(
  quoteResponse: DflowRawQuote,
  userPublicKey: string,
  opts?: {
    wrapAndUnwrapSol?: boolean;
    dynamicComputeUnitLimit?: boolean;
    prioritizationFeeLamports?: unknown;
    timeoutMs?: number;
  },
): Promise<DflowSwapInstructions> {
  if (!dflowEnabled()) throw new Error("dflow disabled");
  const body = {
    quoteResponse,
    userPublicKey,
    wrapAndUnwrapSol: opts?.wrapAndUnwrapSol ?? true,
    dynamicComputeUnitLimit: opts?.dynamicComputeUnitLimit ?? true,
    ...(opts?.prioritizationFeeLamports !== undefined
      ? { prioritizationFeeLamports: opts.prioritizationFeeLamports }
      : {}),
  };
  const t0 = Date.now();
  const r = await fetch(`${DFLOW_HOST}/swap-instructions`, {
    method: "POST",
    cache: "no-store",
    headers: headers({ "content-type": "application/json" }),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(opts?.timeoutMs ?? 8000),
  });
  stats.lastMs = Date.now() - t0;
  stats.lastAt = Date.now();
  if (!r.ok) {
    stats.err += 1;
    if (r.status === 429 || r.status >= 500) downUntil = Date.now() + 5_000;
    throw new Error("dflow swap " + r.status + " " + (await r.text()).slice(0, 160));
  }
  const ins = (await r.json()) as DflowSwapInstructions;
  if (ins.error || !ins.swapInstruction) {
    stats.err += 1;
    throw new Error(ins.error || "dflow missing swapInstruction");
  }
  stats.ok += 1;
  return ins;
}

export async function dflowVenues(timeoutMs = 3500): Promise<string[]> {
  if (!dflowEnabled()) return [];
  const r = await fetch(`${DFLOW_HOST}/venues`, {
    cache: "no-store",
    headers: headers(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) return [];
  const j = (await r.json()) as unknown;
  return Array.isArray(j) ? j.filter((v): v is string => typeof v === "string") : [];
}
