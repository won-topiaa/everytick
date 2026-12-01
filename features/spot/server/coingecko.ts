/**
 * CoinGecko Pro Analyst API (`pro-api.coingecko.com/api/v3`) & Onchain Pro (`/onchain/...`)
 * helper with automatic fallback to public endpoints when `COINGECKO_PRO_API_KEY` is unset.
 *
 * Pro Analyst plan provides 500 req/min across both standard `/coins/markets` and `/onchain`
 * (GeckoTerminal Pro schema) for ultra-fast historical OHLCV backfill with zero 429 stalls.
 */

export const CG_PRO_BASE = "https://pro-api.coingecko.com/api/v3";
export const CG_PUBLIC_BASE = "https://api.coingecko.com/api/v3";
export const GT_PUBLIC_BASE = "https://api.geckoterminal.com/api/v2";

export function cgProKey(env: NodeJS.ProcessEnv = process.env): string {
  return (env.COINGECKO_PRO_API_KEY || env.CG_PRO_API_KEY || "").trim();
}

export function cgProEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return cgProKey(env).length > 0;
}

/** CoinGecko v3 REST endpoint (e.g. `/coins/markets?...`) using Pro when configured. */
export function cgApiRequest(
  path: string,
  env: NodeJS.ProcessEnv = process.env,
): { url: string; headers: Record<string, string>; pro: boolean } {
  const key = cgProKey(env);
  const clean = path.startsWith("/") ? path : "/" + path;
  if (key) {
    return {
      url: CG_PRO_BASE + clean,
      headers: { accept: "application/json", "x-cg-pro-api-key": key },
      pro: true,
    };
  }
  return {
    url: CG_PUBLIC_BASE + clean,
    headers: { accept: "application/json" },
    pro: false,
  };
}

/**
 * CoinGecko Pro Onchain (GeckoTerminal v2 schema) endpoint.
 * Example path: `/networks/solana/pools/<pool>/ohlcv/minute?aggregate=1&limit=1000&currency=usd`
 */
export function cgOnchainRequest(
  path: string,
  env: NodeJS.ProcessEnv = process.env,
): { url: string; headers: Record<string, string>; pro: boolean } {
  const key = cgProKey(env);
  const clean = path.startsWith("/") ? path : "/" + path;
  if (key) {
    return {
      url: CG_PRO_BASE + "/onchain" + clean,
      headers: { accept: "application/json", "x-cg-pro-api-key": key },
      pro: true,
    };
  }
  return {
    url: GT_PUBLIC_BASE + clean,
    headers: { accept: "application/json;version=20230302" },
    pro: false,
  };
}
