import { rawFromBudget } from "../../spot/model/convertamount.ts";
import type { SwapQuoteRequest } from "../../spot/swapclient.ts";
import { isAddress, SOL_MINT } from "../../wallet/model/send.ts";
import { USDC_MINT } from "../../wallet/model/usdg.ts";
import type { ExecutionSpec } from "./universal-compiler.ts";

export function spotQuoteRequest(spec: ExecutionSpec, amount: number): SwapQuoteRequest {
  const sell = spec.side === "sell";
  const nativeSize = sell && spec.unit === "SOL" && spec.mint === SOL_MINT;
  if (spec.route !== "spot_swap" || (!nativeSize && spec.unit !== "USDC") || (!sell && spec.side !== "buy") ||
      !spec.mint || !isAddress(spec.mint) || spec.mint === USDC_MINT) throw new Error("Spot token could not be resolved.");
  if (sell && !(spec.spotPriceUsd && Number.isFinite(spec.spotPriceUsd) && spec.spotPriceUsd > 0)) throw new Error("Live spot price unavailable.");
  const raw = sell
    ? rawFromBudget(amount, nativeSize ? 1 : spec.spotPriceUsd!, { decimals: spec.spotDecimals ?? NaN, multiplier: spec.spotMultiplier ?? NaN })
    : rawFromBudget(amount, 1, { decimals: 6, multiplier: 1 });
  if (!raw) throw new Error("Live token price, units or tradable amount unavailable. Recompile to retry.");
  return { inputMint: sell ? spec.mint : USDC_MINT, outputMint: sell ? USDC_MINT : spec.mint, amount: String(raw), slippageBps: 100 };
}
