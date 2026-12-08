import { stockCatalog } from "@/features/stocks/server/catalog";
import { tradable } from "@/features/stocks/model/catalog";
import { cachedJson } from "@/lib/server/memo";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { rememberIcon } from "@/features/spot/server/tokens";
export const dynamic = "force-dynamic";
/**
 * Every tokenized share on Solana (xStocks, Ondo), one row a company, read from the chain (features/stocks/server/catalog.ts).
 *
 * The whole answer is 700 KB (150 KB over the wire) for 1,700 companies, and most screens need a tenth of it
 * (measured 18 Nov 2026: the Stocks block read all of it every minute to draw 160 cards, the front page 100 KB to
 * show 48 rows). So:
 *   ?part=tradable   only the companies a wallet can buy now (a pool holds money for them), deepest first
 *   ?slim=1          what a list row shows and nothing else, as arrays
 * Both together is the front page's first list. Every answer says how many companies there are in all and in each
 * sector, so tabs can be drawn before the rest is asked for.
 */
export async function GET(req: Request) {
  if (!allow("stockcat:" + clientIp(req), 1, 2, 10)) return Response.json({ error: "rate limited" }, { status: 429 });
  const q = new URL(req.url).searchParams, slim = !!q.get("slim"), part = q.get("part") === "tradable";
  return cachedJson("stockcat:" + (slim ? "s" : "f") + (part ? "t" : "a"), 60_000, () => {
    const cat = stockCatalog();
    for (const c of cat.companies) if (c.mint && c.icon) rememberIcon(c.mint, c.icon);
    const companies = part ? tradable(cat.companies) : cat.companies;
    const counts: Record<string, number> = {};
    for (const c of cat.companies) counts[c.sector] = (counts[c.sector] || 0) + 1;
    const head = { scannedAt: cat.scannedAt, mints: cat.mints, sectors: cat.sectors, total: cat.companies.length, tradable: part ? companies.length : tradable(cat.companies).length, counts };
    if (slim) return { ...head, rows: companies.map((c) => [c.ticker, c.company, c.sector, c.mint, c.price, c.change24h, c.icon, [...new Set([c.issuer, ...c.alt.map((a) => a.issuer)])].join(" · "), c.paused ? 0 : Math.ceil(c.liquidity || 0)]) };
    return { ...cat, ...head, companies };
  }, { "cache-control": "public, max-age=" + (slim ? 60 : 30) });
}
