import type { RouteLeg } from "./routeview.ts";

export type AggregatorId = "dflow" | "jupiter";

export interface QuoteCompareMeta {
  winner: AggregatorId;
  venues: string[];
  jupiterOut: string | null;
  dflowOut: string | null;
  savedBps: number;
  quotedMs: number;
}

export interface DFlowLeg {
  venue?: string;
  marketKey?: string;
  inputMint?: string;
  outputMint?: string;
  inAmount?: string;
  outAmount?: string;
}

export interface DFlowQuoteRaw {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold?: string;
  minOutAmount?: string;
  slippageBps: number;
  priceImpactPct?: string | number;
  routePlan?: DFlowLeg[];
  contextSlot?: number;
}

export interface NormalizedSwapQuote {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  slippageBps: number;
  priceImpactPct: string;
  swapUsdValue?: string;
  platformFee?: { amount: string; feeBps: number } | null;
  routePlan: RouteLeg[];
  contextSlot?: number;
  timeTaken?: number;
  aggregator?: AggregatorId;
  _dflow?: DFlowQuoteRaw;
  meta?: QuoteCompareMeta;
}

/** Converts a DFlow Trade API quote response into Everytick's canonical Quote shape while keeping the raw payload for /swap-instructions. */
export function normalizeDFlowQuote(raw: DFlowQuoteRaw): NormalizedSwapQuote | null {
  if (!raw || !raw.inputMint || !raw.outputMint || !raw.inAmount || !raw.outAmount) return null;
  try {
    if (BigInt(raw.outAmount) <= 0n) return null;
  } catch {
    return null;
  }
  const threshold = raw.otherAmountThreshold || raw.minOutAmount || raw.outAmount;
  const legs: RouteLeg[] = Array.isArray(raw.routePlan)
    ? raw.routePlan.map((leg) => ({
        percent: 100,
        swapInfo: {
          ammKey: String(leg.marketKey || ""),
          label: String(leg.venue || "Solana DEX"),
          inputMint: String(leg.inputMint || raw.inputMint),
          outputMint: String(leg.outputMint || raw.outputMint),
        },
      }))
    : [];
  return {
    inputMint: raw.inputMint,
    outputMint: raw.outputMint,
    inAmount: String(raw.inAmount),
    outAmount: String(raw.outAmount),
    otherAmountThreshold: String(threshold),
    slippageBps: Number(raw.slippageBps) || 50,
    priceImpactPct: raw.priceImpactPct != null ? String(raw.priceImpactPct) : "0",
    routePlan: legs,
    contextSlot: raw.contextSlot,
    aggregator: "dflow",
    _dflow: raw,
  };
}

export function routeVenues(routePlan: RouteLeg[] | undefined): string[] {
  if (!Array.isArray(routePlan)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const leg of routePlan) {
    const lbl = leg?.swapInfo?.label?.trim();
    if (lbl && !seen.has(lbl)) {
      seen.add(lbl);
      out.push(lbl);
    }
  }
  return out.slice(0, 4);
}

/**
 * Picks the strictly better output amount across competing Solana aggregators (DFlow JIT/RFQ vs Jupiter)
 * and computes exact basis points saved vs the runner-up.
 */
export function pickBestQuote<T extends NormalizedSwapQuote>(
  candidates: { jupiter?: T | null; dflow?: T | null },
  quotedMs = 0,
): (T & { aggregator: AggregatorId; meta: QuoteCompareMeta }) | null {
  const jup = candidates.jupiter || null;
  const df = candidates.dflow || null;
  if (!jup && !df) return null;

  const jupOut = jup ? BigInt(jup.outAmount) : 0n;
  const dfOut = df ? BigInt(df.outAmount) : 0n;

  let winner: AggregatorId;
  let picked: T;
  let savedBps = 0;

  if (df && (!jup || dfOut > jupOut)) {
    winner = "dflow";
    picked = df;
    if (jupOut > 0n) {
      savedBps = Number(((dfOut - jupOut) * 100_000n) / jupOut) / 10;
    }
  } else {
    winner = "jupiter";
    picked = jup!;
    if (dfOut > 0n && jupOut > dfOut) {
      savedBps = Number(((jupOut - dfOut) * 100_000n) / dfOut) / 10;
    }
  }

  return {
    ...picked,
    aggregator: winner,
    meta: {
      winner,
      venues: routeVenues(picked.routePlan),
      jupiterOut: jup ? jup.outAmount : null,
      dflowOut: df ? df.outAmount : null,
      savedBps: Math.round(savedBps * 10) / 10,
      quotedMs: Math.max(0, Math.round(quotedMs)),
    },
  };
}
