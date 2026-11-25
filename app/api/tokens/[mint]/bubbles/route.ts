import { bubbleMap } from "@/features/asset/server/bubbles";
import { isMint } from "@/features/spot/model/spot";
export const dynamic = "force-dynamic";
/** Our bubble map of a token (features/asset/server/bubbles.ts): { reading: true } while it is first built. */
export async function GET(_req: Request, ctx: { params: Promise<{ mint: string }> }) {
  const { mint } = await ctx.params;
  if (!isMint(mint)) return Response.json({ error: "not a token" }, { status: 400 });
  const map = bubbleMap(mint);
  return Response.json(map || { reading: true }, { headers: { "cache-control": map ? "public, max-age=0, s-maxage=60" : "no-store" } });
}
