import { cgSearchPools, cgTokenDetail } from "@/features/spot/server/coingecko";
import { rememberIcon, searchTokens } from "@/features/spot/server/tokens";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  if (!allow("tokens-search:" + clientIp(req), 1, 3, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  const q = (new URL(req.url).searchParams.get("q") || "").trim();
  if (!q.length || q.length > 128) return Response.json({ items: [] });
  try {
    const r = await searchTokens(q);
    const items = Array.isArray(r.items) ? [...r.items] : [];
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q) && !items.some((x) => x.mint === q)) {
      const exact = await cgTokenDetail(q).catch(() => null);
      if (exact) {
        if (exact.iconUrl) rememberIcon(exact.mint, exact.iconUrl);
        items.unshift({
          mint: exact.mint,
          name: exact.name,
          symbol: exact.symbol,
          icon: `/api/tokens/icon/${exact.mint}`,
          decimals: exact.decimals,
          dev: null,
          launchpad: exact.dex,
          verified: false,
          price: exact.price,
          mcap: exact.mcap,
          fdv: exact.fdv,
          liquidity: exact.liquidity,
          vol24h: exact.vol24h,
          vol1h: exact.vol1h,
          vol5m: exact.vol5m,
          buyUsd1h: null,
          sellUsd1h: null,
          change24h: exact.change24h,
          change1h: exact.change1h,
          change5m: exact.change5m,
          buys1h: exact.buys1h,
          sells1h: exact.sells1h,
          traders1h: 0,
          holders: null,
          dev_pct: null,
          top10_pct: null,
          mintRenounced: null,
          freezeRenounced: null,
          organic: null,
          createdAt: exact.createdAt,
          curve: null,
          graduatedAt: null,
          graduatedPool: exact.pool,
          ageSec: exact.createdAt ? Math.max(0, Math.floor((Date.now() - exact.createdAt) / 1000)) : null,
          risk: 0,
          flags: [],
          socials: {},
          program: "spl",
        } as unknown as (typeof items)[number]);
      }
    }
    if (items.length < 10 && q.length >= 2) {
      const seen = new Set(items.map((x) => x.mint));
      const extra = await cgSearchPools(q).catch(() => []);
      for (const p of extra) {
        if (seen.has(p.mint)) continue;
        seen.add(p.mint);
        if (p.iconUrl) rememberIcon(p.mint, p.iconUrl);
        items.push({
          mint: p.mint,
          name: p.name,
          symbol: p.symbol,
          icon: `/api/tokens/icon/${p.mint}`,
          decimals: p.decimals,
          dev: null,
          launchpad: p.dex,
          verified: false,
          price: p.price,
          mcap: p.mcap,
          liquidity: p.liquidity,
          vol24h: p.vol24h,
          vol1h: p.vol1h,
          vol5m: p.vol5m,
          buyUsd1h: null,
          sellUsd1h: null,
          change24h: p.change24h,
          change1h: p.change1h,
          change5m: p.change5m,
          buys1h: p.buys1h,
          sells1h: p.sells1h,
          traders1h: p.traders1h,
          holders: null,
          dev_pct: null,
          top10_pct: null,
          mintRenounced: null,
          freezeRenounced: null,
          organic: null,
          createdAt: p.createdAt,
          curve: null,
          graduatedAt: null,
          ageSec: p.createdAt ? Math.max(0, Math.floor((Date.now() - p.createdAt) / 1000)) : null,
          risk: 0,
          flags: [],
          socials: {},
          program: "token",
        } as unknown as (typeof items)[number]);
        if (items.length >= 20) break;
      }
    }
    return Response.json({ ...r, items }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ items: [], partial: true, error: String((e as Error).message) });
  }
}
