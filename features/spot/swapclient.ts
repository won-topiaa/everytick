import type { RouteLeg } from "./model/routeview";

export type Quote = {
  inputMint: string;
  outputMint: string;
  requested: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  priceImpactPct: string;
  swapUsdValue?: string;
  slippageBps: number;
  routePlan: RouteLeg[];
  platformFee?: { amount: string; feeBps: number } | null;
  fee?: { bps: number; lamports: number; side: "buy" | "sell"; mint?: "SOL" | "USDC" | "USDT" | "USDG"; atoms?: number } | null;
  aggregator?: "dflow" | "jupiter";
  meta?: { winner: "dflow" | "jupiter"; venues: string[]; jupiterOut: string | null; dflowOut: string | null; savedBps: number; quotedMs: number };
  auto?: { bps: number; volBps: number | null } | null;
};

function fromB64(s: string) { const bin = atob(s); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }

export type SwapQuoteRequest = { inputMint: string; outputMint: string; amount: string; slippageBps: number; deposit?: "phoenix" };

export async function requestSwapQuote({ inputMint, outputMint, amount, slippageBps, deposit }: SwapQuoteRequest): Promise<Quote> {
  const params = new URLSearchParams({ in: inputMint, out: outputMint, amount, slippageBps: String(slippageBps) });
  if (deposit) params.set("deposit", deposit);
  const r = await fetch("/api/swap/quote?" + params, { cache: "no-store" });
  const q = await r.json();
  if (!r.ok) throw new Error(q?.error || "No live swap route returned.");
  if (q?.inputMint !== inputMint || q.outputMint !== outputMint || q.requested !== amount || q.slippageBps !== slippageBps ||
      typeof q.outAmount !== "string" || !/^[1-9]\d*$/.test(q.outAmount)) throw new Error("Swap quote does not match the requested trade.");
  return q;
}

export async function rpc<T>(method: string, params: unknown[], signal?: AbortSignal): Promise<T> {
  const r = await fetch("/api/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || "rpc");
  return j.result;
}

export async function buildWalletSwap(quote: Quote, owner: string, priority: "normal" | "fast" | "turbo", deposit?: "phoenix") {
  const response = await fetch("/api/swap/tx", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quote, user: owner, priority, deposit }) });
  const result = await response.json();
  if (!response.ok || !result.swapTransaction) throw new Error(result.error || "Could not build the swap.");
  return { wire: fromB64(result.swapTransaction), ticketConfirmation: result.ticketConfirmation === true };
}
