import { cgMarketNarratives } from "@/features/spot/server/coingecko";
import { allow, clientIp } from "@/lib/server/ratelimit";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!allow("mnarr:" + clientIp(req), 1, 6, 24)) {
    return Response.json({ error: "rate limited" }, { status: 429 });
  }
  const data = await cgMarketNarratives();
  return Response.json(
    data || {
      solUsd: null,
      solChange24h: null,
      btcUsd: null,
      btcChange24h: null,
      ethUsd: null,
      ethChange24h: null,
      sectors: [],
      trending: [],
      updatedAt: Date.now(),
    },
    { headers: { "cache-control": "public, max-age=45, stale-while-revalidate=90" } },
  );
}
