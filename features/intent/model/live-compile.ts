import { spotQuoteRequest } from "./spot-quote.ts";
import type { CompiledUniversalIntent, CompileContext, SentenceToken } from "./universal-compiler.ts";

const positive = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
const unavailable = (): never => { throw new Error("Live market or route details are unavailable."); };

export function marketMark(plan: CompiledUniversalIntent): number {
  const asset = plan.tokens.find((t): t is Extract<SentenceToken, { type: "asset" }> =>
    t.type === "asset" && t.symbol === plan.execution.symbol);
  return positive(asset?.price) ? asset.price : unavailable();
}

function validToken(t: SentenceToken): boolean {
  switch (t?.type) {
    case "asset": return typeof t.symbol === "string" && typeof t.logo === "string" && (t.price == null || typeof t.price === "number");
    case "amount": case "leverage": return positive(t.value);
    case "venue": return typeof t.name === "string" && typeof t.logo === "string";
    case "condition": case "risk": return typeof t.display === "string";
    case "action": case "metric": case "text": return typeof t.value === "string";
    default: return false;
  }
}

/** At the API boundary, also verify that compiler defaults were backed by this live context. */
export function readLiveCompile(value: unknown, text: string, ctx?: CompileContext): CompiledUniversalIntent {
  const plan = value as CompiledUniversalIntent | null;
  if (!plan || plan.rawInput !== text.trim() || typeof plan.categoryLabel !== "string" || typeof plan.headline !== "string" ||
      typeof plan.subline !== "string" || !Array.isArray(plan.tokens) || !plan.tokens.length || !plan.tokens.every(validToken) ||
      !Array.isArray(plan.alternatives) || !plan.alternatives.every(a => typeof a?.label === "string" && typeof a.prompt === "string")) return unavailable();
  const spec = plan.execution;
  if (!spec || (!positive(spec.amount) && !(spec.route === "multiply_close" && spec.amount === 0)) ||
      !["USDC", "SOL", "TOKEN"].includes(spec.unit) || (spec.leverage !== undefined && !positive(spec.leverage))) return unavailable();
  if (spec.route !== "multi_step" && plan.steps !== undefined) return unavailable();
  switch (spec.route) {
    case "multi_step":
      if (!Array.isArray(plan.steps) || plan.steps.length < 2 || plan.steps.length > 4) return unavailable();
      for (const step of plan.steps) {
        if (typeof step?.rawInput !== "string" || step.execution?.route === "multi_step") return unavailable();
        readLiveCompile(step, step.rawInput, ctx);
      }
      break;
    case "spot_swap":
      spotQuoteRequest(spec, spec.amount);
      if (!plan.tokens.some(t => t.type === "asset" && t.symbol === spec.symbol) ||
          !plan.tokens.some(t => t.type === "amount" && t.value === spec.amount && t.unit === spec.unit) ||
          (spec.side === "sell" && marketMark(plan) !== spec.spotPriceUsd)) return unavailable();
      break;
    case "perp_event_trigger": case "perp_price_trigger": case "rwa_hedge": case "perp_market": {
      const mark = marketMark(plan);
      if (!spec.symbol || !["long", "short"].includes(spec.side ?? "") || !positive(spec.leverage) ||
          (ctx && !ctx.markets.some(m => m.symbol === spec.symbol && m.mark === mark))) return unavailable();
      if (spec.route === "perp_price_trigger" && !positive(spec.triggerPrice)) return unavailable();
      if (spec.route === "perp_event_trigger" && (!spec.eventCondition?.marketId || !positive(spec.eventCondition.thresholdProb) ||
          (ctx && !ctx.predictEvents.some(e => e.marketId === spec.eventCondition?.marketId)))) return unavailable();
      break;
    }
    case "predict_buy":
      if (!spec.predictMarketId || !positive(spec.predictPrice) || spec.predictPrice >= 1 ||
          (ctx && !ctx.predictEvents.some(e => e.marketId === spec.predictMarketId))) return unavailable();
      break;
    case "lend_txl":
      if (!spec.lendId || !spec.lendKind || !spec.lendAction ||
          (ctx && !ctx.lendPools.some(p => p.kind === spec.lendKind && p.id === spec.lendId))) return unavailable();
      break;
    case "multiply_open": case "multiply_close":
      if (!spec.multiplyProtocol || !spec.symbol ||
          (ctx && !ctx.multiplyPools.some(p => p.protocol === spec.multiplyProtocol && p.symbol === spec.symbol))) return unavailable();
      break;
    case "sweep_margin": break;
    default: return unavailable();
  }
  return plan;
}
