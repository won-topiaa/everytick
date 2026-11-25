import { newsFront } from "@/features/news/server/front";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/**
 * The news front: a lead, top stories and sections by subject, from every feed (features/news/model/front.ts).
 * Served by the worker, where the news engine runs: its feeds, article reads and picture resizing stay off the
 * process that carries orders. The pictures it stores are files, served by either process.
 */
export async function GET(req: Request) {
  if (!allow("newsfront:" + clientIp(req), 1, 2, 10)) return Response.json({ error: "rate limited" }, { status: 429 });
  try { return Response.json(await newsFront(), { headers: { "cache-control": "public, max-age=30, stale-while-revalidate=120" } }); }
  catch { return Response.json({ error: "unavailable" }, { status: 503 }); }
}
