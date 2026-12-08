import { cgTokenSafety, cgTopTraders, cgWhaleTrades, hasCgPro } from "@/features/spot/server/coingecko";
import { knownPools } from "@/features/spot/server/tokens";
import { allow, clientIp } from "@/lib/server/ratelimit";

export const dynamic = "force-dynamic";
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  if (!allow("tintel:" + clientIp(req), 1, 8, 30)) {
    return Response.json({ error: "rate limited" }, { status: 429 });
  }
  const { mint } = await ctx.params;
  if (!MINT_RE.test(mint)) {
    return Response.json({ error: "invalid mint" }, { status: 400 });
  }
  if (!hasCgPro()) {
    return Response.json({ ok: false, topTraders: [], safety: null, whaleTrades: [], pool: null });
  }
  const params = new URL(req.url).searchParams;
  const section = params.get("section") || "all";
  const minUsd = Math.max(100, Math.min(1_000_000, Number(params.get("minUsd") || 1000) || 1000));
  const poolHint = knownPools(mint)[0] || null;

  const [topTraders, safety, whales] = await Promise.all([
    section === "all" || section === "traders" ? cgTopTraders(mint, 15) : Promise.resolve(undefined),
    section === "all" || section === "safety" ? cgTokenSafety(mint) : Promise.resolve(undefined),
    section === "all" || section === "whales" ? cgWhaleTrades(mint, minUsd, poolHint) : Promise.resolve(undefined),
  ]);

  return Response.json(
    {
      ok: true,
      mint,
      ...(topTraders !== undefined ? { topTraders } : {}),
      ...(safety !== undefined ? { safety } : {}),
      ...(whales !== undefined ? { whaleTrades: whales.trades, pool: whales.pool } : {}),
    },
    { headers: { "cache-control": "public, max-age=15, stale-while-revalidate=30" } },
  );
}
