import { tradeMarkets } from "@/features/perps/server/venuetrade";
export const dynamic = "force-dynamic";
/** Every market we can place an order on, venue by venue. */
export async function GET() {
  try { return Response.json(await tradeMarkets(), { headers: { "cache-control": "public, max-age=2, s-maxage=3, stale-while-revalidate=20" } }); }
  catch (e) { return Response.json({ error: String((e as Error).message) }, { status: 502, headers: { "cache-control": "no-store" } }); }
}
