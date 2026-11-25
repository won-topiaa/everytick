import { tokenLp } from "@/features/asset/server/lp";
import { isMint } from "@/features/spot/model/spot";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

/** Pools a token's liquidity can be provided to, and what each paid its providers over the last day. */
export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  if (!allow("lp:" + clientIp(req), 1, 2, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  const { mint } = await ctx.params;
  if (!isMint(mint)) return Response.json({ error: "bad mint" }, { status: 400 });
  try { return Response.json(await tokenLp(mint), { headers: { "cache-control": "public, max-age=30" } }); }
  catch (e) { return Response.json({ error: String((e as Error).message) === "busy" ? "busy" : "unavailable" }, { status: 503, headers: { "cache-control": "no-store" } }); }
}
