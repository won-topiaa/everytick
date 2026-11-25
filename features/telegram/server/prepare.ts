import "server-only";
import { WEB_URL, ROLE } from "@/lib/server/role";
import { holdings } from "@/features/spot/server/holdings";
import { quote, buildSwap, SOL } from "@/features/spot/server/swap";
import type { Intent } from "./db";

type Market = { symbol: string; baseLotsDecimals: number; mark?: number; mid?: number };
type Position = { symbol: string; basePositionLots: string };
type Account = { decimals?: Record<string, number>; state?: { snapshot?: { subaccounts: { subaccountIndex: number; positions: Position[] }[] } } };

async function internal<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error("Market data or the order service is unavailable.");
  return response.json();
}

/** The amount, asset, side and account are read from the bot's stored plan. */
export async function prepareOrder(order: Intent, priority: "normal" | "fast" | "turbo", slip: number | "auto", ref: string) {
  const { plan, wallet } = order;
  if (plan.kind === "buy" || plan.kind === "sell") {
    const mint = String(plan.mint);
    let amount: bigint;
    if (plan.kind === "sell") {
      const balance = (await holdings(wallet)).rows.find(row => row.mint === mint);
      if (!balance?.raw) throw new Error("No token balance is available for this order.");
      amount = BigInt(balance.raw) * BigInt(Math.round(Number(plan.percent) * 100)) / 10_000n;
    } else amount = BigInt(Math.round(Number(plan.sol) * 1e9));
    if (amount <= 0n) throw new Error("The order is below the smallest trade size.");
    const buy = plan.kind === "buy";
    const q = await quote(buy ? SOL : mint, buy ? mint : SOL, amount.toString(), slip);
    return (await buildSwap(q, wallet, priority, ref)).swapTransaction;
  }

  if (plan.kind !== "perp" && plan.kind !== "close") throw new Error("Unknown order type.");
  const web = ROLE === "all" ? "http://127.0.0.1:" + (process.env.PORT || 3100) : WEB_URL;
  const { markets } = await internal<{ markets: Market[] }>(web + "/api/live/markets");
  const market = markets.find(m => m.symbol === plan.symbol);
  const mark = market?.mark ?? market?.mid;
  if (!market || !mark || mark <= 0) throw new Error("No current price for this market.");
  const unit = 10 ** market.baseLotsDecimals;
  let side = plan.side, quantity: number;
  if (plan.kind === "close") {
    const account = await internal<Account>(web + "/api/live/account?authority=" + encodeURIComponent(wallet));
    const cross = account.state?.snapshot?.subaccounts.find(sub => sub.subaccountIndex === 0);
    const lots = Number(cross?.positions.find(p => p.symbol === market.symbol)?.basePositionLots ?? 0);
    side = lots > 0 ? "short" : "long";
    quantity = Math.abs(lots) / 10 ** (account.decimals?.[market.symbol] ?? market.baseLotsDecimals);
  } else quantity = Math.floor(Number(plan.usd) / mark * unit) / unit;
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error("No tradable quantity for this order.");
  const prepared = await internal<{ ok: boolean; tx?: string }>("http://127.0.0.1:" + (process.env.RELAY_PORT || "8791") + "/tx", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ authority: wallet, kind: "market", symbol: market.symbol, side, quantity, mark, reduceOnly: plan.kind === "close", speed: "standard" }),
  });
  if (!prepared.ok || !prepared.tx) throw new Error("Could not prepare this order.");
  return prepared.tx;
}
