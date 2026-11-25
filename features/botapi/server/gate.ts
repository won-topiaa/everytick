import "server-only";
/**
 * The door of the trading API: who is asking (the key's wallet), whether they may ask now (a budget per wallet,
 * not per address, so a bot on a shared host is not starved by its neighbours), and the shape of every answer.
 */
import { keyFrom, readKey } from "../model/key";
import { apiSecret } from "@/lib/server/apisecret";
import { readObjectBody } from "@/lib/server/request-body";
import { allow } from "@/lib/server/ratelimit";

export type Code = "no_key" | "bad_key" | "expired_key" | "not_set_up" | "rate_limited" | "bad_request" | "not_your_wallet" | "unsealed_quote" | "changed_quote" | "stale_quote" | "no_route" | "upstream" | "not_found" | "alpha_closed" | "rejected";

const HEAD = { "cache-control": "no-store" };
export const ok = (body: object, status = 200) => Response.json(body, { status, headers: HEAD });
export const fail = (code: Code, message: string, status: number) => Response.json({ error: { code, message } }, { status, headers: HEAD });

/** budgets per wallet: [cost of one call, refill per second, burst] */
export const BUDGET = { quote: [1, 5, 20], build: [1, 2, 8], send: [1, 2, 10], read: [1, 10, 30] } as const;

export function caller(req: Request, budget: keyof typeof BUDGET): { wallet: string; expiresSec: number } | Response {
  const secret = apiSecret();
  if (!secret) return fail("not_set_up", "API keys are not switched on on this server yet.", 503);
  const k = readKey(keyFrom(req.headers), secret, Date.now());
  if (!k.ok) return fail(k.code, k.message, 401);
  const [cost, rate, burst] = BUDGET[budget];
  if (!allow("v1:" + budget + ":" + k.wallet, cost, rate, burst)) return fail("rate_limited", "Too many calls for this wallet. Slow down; the budget refills every second.", 429);
  return { wallet: k.wallet, expiresSec: k.expiresSec };
}

export async function body<T extends object>(req: Request, max = 64 * 1024): Promise<T | null> {
  const result = await readObjectBody<T>(req, max);
  return result.ok ? result.value : null;
}

/** An upstream error in words a bot's log can use, without the router's raw text. */
export function upstream(e: unknown): Response {
  const m = String((e as Error)?.message || e);
  if (/COULD_NOT_FIND|NO_ROUTES|no route/i.test(m)) return fail("no_route", "No route for this pair and size.", 422);
  if (/too large/i.test(m)) return fail("no_route", "This route is too large for one transaction. Try a smaller size.", 422);
  return fail("upstream", "The router did not answer. Try again in a moment.", 502);
}
