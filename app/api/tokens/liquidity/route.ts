import { allow, clientIp } from "@/lib/server/ratelimit";
import { liquidity } from "@/features/spot/server/liquidity";
export const dynamic = "force-dynamic";
/** New pools, liquidity added and pulled, live (features/spot/server/liquidity.ts). The static segment beats [mint]. */
export async function GET(req: Request) {
  if (!allow("tliq:" + clientIp(req), 1, 6, 24)) return Response.json({ error: "rate limited" }, { status: 429 });
  return Response.json(await liquidity(), { headers: { "cache-control": "public, max-age=0, s-maxage=1, stale-while-revalidate=5" } });
}
