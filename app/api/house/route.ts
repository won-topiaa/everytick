import { house } from "@/features/house/server/house";
export const dynamic = "force-dynamic";
/** The house's numbers (features/house): public, read from the chain; the page polls it. */
export async function GET() {
  try { return Response.json(await house(), { headers: { "cache-control": "public, max-age=0, s-maxage=5" } }); }
  catch { return Response.json({ error: "The house figures are not answering right now." }, { status: 503 }); }
}
