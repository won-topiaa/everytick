/**
 * A major crypto asset's own figures (market cap, supply, its high), for markets whose asset is not a Solana token
 * we can read ourselves: BTC, ETH, SOL itself, XRP and the like. One public source, CoinGecko's markets list asked
 * by ticker (the top-ranked coin of that ticker), every asked ticker in one call, kept ten minutes. Perps quoted
 * per thousand (kPEPE) are asked as the coin (PEPE).
 */
import "server-only";
import type { CoinFacts } from "@/features/asset/model/research";

const KEEP_MS = 10 * 60_000;
const G = globalThis as { __etCoins?: Map<string, { at: number; facts: CoinFacts | null }> };
const cache = G.__etCoins ??= new Map();
const coinOf = (symbol: string) => (/^k[A-Z]/.test(symbol) ? symbol.slice(1) : symbol).toLowerCase();
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export async function coinFacts(symbols: string[]): Promise<Record<string, CoinFacts | null>> {
  const now = Date.now();
  const stale = symbols.filter((s) => !cache.has(s) || now - cache.get(s)!.at > KEEP_MS);
  if (stale.length) {
    try {
      const cgKey = (process.env.COINGECKO_PRO_API_KEY || "").trim(); const r = await fetch((cgKey ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3") + "/coins/markets?vs_currency=usd&include_tokens=top&symbols=" + [...new Set(stale.map(coinOf))].join(","), { signal: AbortSignal.timeout(8000), headers: cgKey ? { accept: "application/json", "x-cg-pro-api-key": cgKey } : { accept: "application/json" } });
      if (r.ok) {
        const rows = await r.json() as Record<string, unknown>[];
        const by = new Map(rows.map((x) => [String(x.symbol).toLowerCase(), x]));
        for (const s of stale) {
          const x = by.get(coinOf(s));
          cache.set(s, { at: now, facts: x ? { symbol: s, name: String(x.name || s), rank: n(x.market_cap_rank), price: n(x.current_price), mcap: n(x.market_cap), fdv: n(x.fully_diluted_valuation), volume24h: n(x.total_volume),
            circulating: n(x.circulating_supply), total: n(x.total_supply), max: n(x.max_supply), ath: n(x.ath), athAt: typeof x.ath_date === "string" ? x.ath_date : null, at: now } : null });
        }
      }
    } catch { /* what was kept stays */ }
  }
  return Object.fromEntries(symbols.map((s) => [s, cache.get(s)?.facts ?? null]));
}
