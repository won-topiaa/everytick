import { createHash } from "node:crypto";
import { encodeCandles as columns } from "@/features/charts/model/columns";
import { tokenCandles, tokenCandlesBefore, validMint } from "@/features/spot/server/tokentape";
import { knownPools, tokenKnown } from "@/features/spot/server/tokens";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
const IVS = new Set([1, 15, 60, 300, 900, 3600, 14400, 86400]);
export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  if (!allow("tcandles:" + clientIp(req), 1, 16, 80)) return Response.json({ error: "rate limited" }, { status: 429 });
  const { mint } = await ctx.params;
  if (!validMint(mint)) return Response.json({ error: "bad mint" }, { status: 400 });
  const params = new URL(req.url).searchParams;
  const interval = Number(params.get("interval") || 60);
  if (!IVS.has(interval)) return Response.json({ error: "bad interval" }, { status: 400 });
  const known = tokenKnown(mint);
  const born = known?.createdAt ?? null;
  const isToken2022 = known?.program === "token-2022";
  if (params.has("before")) {
    const before = Number(params.get("before"));
    if (!Number.isSafeInteger(before) || before <= 0 || before > Math.ceil(Date.now()/1000)) return Response.json({ error: "Invalid history cursor" }, { status: 400 });
    try {
      const page = await tokenCandlesBefore(mint, interval, before, born);
      return Response.json({ mint, interval, cols: columns(page.bars), more: page.more, nextBefore: page.bars[0]?.time });
    } catch {
      return Response.json(
        { mint, interval, cols: columns([]), more: false, transient: true },
        { status: 200, headers: { "cache-control": "no-store" } },
      );
    }
  }
  const r = await tokenCandles(mint, interval, knownPools(mint), born, isToken2022);
  const b = r.bars;
  // An interior backfill can leave both ends and the length untouched.
  const revision = createHash("sha256").update(JSON.stringify(b)).digest("base64url");
  const have = params.get("have");
  if (have === revision && b.length)
    return Response.json({ interval, now: Date.now(), same: true, loading: r.loading, complete: r.complete, live: r.live }, { headers: { "cache-control": "no-store" } });
  return Response.json({
    revision, interval, now: Date.now(), coverFrom: r.coverFrom, complete: r.complete, loading: r.loading, live: r.live, prints: r.prints,
    cols: columns(b),
  }, { headers: { "cache-control": r.loading || !b.length ? "no-store" : "public, max-age=1, stale-while-revalidate=2" } });
}
