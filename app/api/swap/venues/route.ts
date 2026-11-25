import { swapVenues } from "@/features/spot/server/swap";
export const dynamic = "force-dynamic";
export async function GET() {
  return Response.json(await swapVenues(), { headers: { "cache-control": "public, max-age=300, stale-while-revalidate=1800" } });
}
