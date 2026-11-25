import { tokenHolders } from "@/features/asset/server/holders";
import { isMint } from "@/features/spot/model/spot";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

/** A token's largest holders and how concentrated its supply is: { count, top, top10, pools, exchanges, locked, funded, at, stale }. */
export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  if (!allow("holders:" + clientIp(req), 1, 2, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  const { mint } = await ctx.params;
  if (!isMint(mint)) return Response.json({ error: "bad mint" }, { status: 400 });
  try { return Response.json(await tokenHolders(mint), { headers: { "cache-control": "public, max-age=20" } }); }
  catch (e) { return Response.json({ error: String((e as Error).message) === "busy" ? "busy" : "unavailable" }, { status: 503, headers: { "cache-control": "no-store" } }); }
}
