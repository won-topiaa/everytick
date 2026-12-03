import { cgBatchTokenPrices } from "@/features/spot/server/coingecko";
import { allow, clientIp } from "@/lib/server/ratelimit";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!allow("tprices:" + clientIp(req), 1, 6, 24)) {
    return Response.json({ error: "rate limited" }, { status: 429 });
  }
  const raw = (new URL(req.url).searchParams.get("mints") || "").trim();
  if (!raw) return Response.json({ prices: {} });
  const mints = raw.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 100);
  const prices = await cgBatchTokenPrices(mints);
  return Response.json(
    { prices, count: Object.keys(prices).length, updatedAt: Date.now() },
    { headers: { "cache-control": "public, max-age=10, stale-while-revalidate=20" } },
  );
}
