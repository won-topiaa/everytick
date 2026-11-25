import { searchTokens } from "@/features/spot/server/tokens";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  if (!allow("tokens-search:" + clientIp(req), 1, 3, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  const q = (new URL(req.url).searchParams.get("q") || "").trim();
  if (!q.length || q.length > 128) return Response.json({ items: [] });
  // never an error for "the outside index is busy": what we hold ourselves is still an answer, marked partial
  try { const r = await searchTokens(q); return Response.json(r, { headers: { "cache-control": "no-store" } }); }
  catch (e) { return Response.json({ items: [], partial: true, error: String((e as Error).message) }); }
}
