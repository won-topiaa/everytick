import { swapVenues } from "@/features/spot/server/swap";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  if (!allow("swapvenues:" + clientIp(req), 1, 10, 40)) return Response.json({ error: "rate limited" }, { status: 429 });
  return Response.json(await swapVenues(), { headers: { "cache-control": "public, max-age=300, stale-while-revalidate=1800" } });
}
