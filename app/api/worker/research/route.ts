import { stockFacts, tokenFacts } from "@/features/asset/server/research";
import { coinFacts } from "@/features/asset/server/coins";
import { cachedJson } from "@/lib/server/memo";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { ROLE } from "@/lib/server/role";
export const dynamic = "force-dynamic";

/**
 * Research facts for up to four assets: ?mints=<mint,…>&stocks=<TICKER,…>.
 * Tokens: supply, concentration, our launch analysis, the protocol behind it. Stocks: figures from SEC filings.
 */
export async function GET(req: Request) {
  if (!allow("research:" + clientIp(req), 1, 1, 12)) return Response.json({ error: "rate limited" }, { status: 429 });
  if (ROLE === "web") return Response.json({ error: "unavailable" }, { status: 503 });
  const url = new URL(req.url);
  const list = (k: string, re: RegExp) => [...new Set((url.searchParams.get(k) || "").split(",").map((x) => x.trim()).filter((x) => re.test(x)))].slice(0, 4);
  const mints = list("mints", /^[1-9A-HJ-NP-Za-km-z]{32,44}$/), stocks = list("stocks", /^[A-Z][A-Z0-9.]{0,6}$/), coins = list("coins", /^k?[A-Z][A-Z0-9]{0,9}$/);
  if (!mints.length && !stocks.length && !coins.length) return Response.json({ error: "nothing asked" }, { status: 400 });
  try {
    return await cachedJson("research:" + mints.join(",") + "|" + stocks.join(",") + "|" + coins.join(","), 30_000, async () => {
      const [t, s, c] = await Promise.all([Promise.all(mints.map((m) => tokenFacts(m).catch(() => null))), Promise.all(stocks.map((x) => stockFacts(x).catch(() => null))), coins.length ? coinFacts(coins).catch(() => ({})) : {}]);
      return { coins: c, tokens: Object.fromEntries(mints.map((m, i) => [m, t[i]])), stocks: Object.fromEntries(stocks.map((x, i) => [x, s[i]])), sources: ["Listed companies: SEC filings (trailing twelve months)", "Protocols: DefiLlama, matched by token address", "Tokens: Jupiter token data and our own launch analysis"] };
    });
  } catch { return Response.json({ error: "unavailable" }, { status: 503 }); }
}
