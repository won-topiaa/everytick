import { bubbleMap } from "@/features/asset/server/bubbles";
import { isMint } from "@/features/spot/model/spot";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/** Real on-chain bubble map: returns Stage-1 real holders & known funders immediately (<400ms), then upgrades with full transfer links. */
export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  if (!allow("tbubbles:" + clientIp(req), 1, 2, 12)) return Response.json({ error: "rate limited" }, { status: 429 });
  const { mint } = await ctx.params;
  if (!isMint(mint)) return Response.json({ error: "not a token" }, { status: 400 });
  const map = await bubbleMap(mint);
  return Response.json(map || { reading: true }, {
    headers: { "cache-control": map && !map.enriching ? "public, max-age=0, s-maxage=60" : "no-store" },
  });
}
