import { bubbleMap } from "@/features/asset/server/bubbles";
import { isMint } from "@/features/spot/model/spot";
export const dynamic = "force-dynamic";
/** Real on-chain bubble map: returns Stage-1 real holders & known funders immediately (<400ms), then upgrades with full transfer links. */
export async function GET(_req: Request, ctx: { params: Promise<{ mint: string }> }) {
  const { mint } = await ctx.params;
  if (!isMint(mint)) return Response.json({ error: "not a token" }, { status: 400 });
  const map = await bubbleMap(mint);
  return Response.json(map || { reading: true }, {
    headers: { "cache-control": map && !map.enriching ? "public, max-age=0, s-maxage=60" : "no-store" },
  });
}
