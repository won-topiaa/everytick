import { allow, clientIp } from "@/lib/server/ratelimit";
import { ROLE, WORKER_URL } from "@/lib/server/role";
import { getOutlook, outlookScoreUrl } from "@/features/scout/server/outlook";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  if (!allow("scout-outlook:" + clientIp(req), 1, 1, 12)) return Response.json({ error: "Rate limited" }, { status: 429 });
  if (ROLE === "web") {
    const u = new URL(req.url);
    try {
      const r = await fetch(WORKER_URL + u.pathname + u.search, { cache: "no-store", signal: AbortSignal.timeout(8000) });
      return new Response(await r.arrayBuffer(), { status: r.status, headers: { "content-type": r.headers.get("content-type") || "application/json", "cache-control": "no-store" } });
    } catch { return Response.json({ error: "Forecast unavailable" }, { status: 503 }); }
  }
  if (new URL(req.url).searchParams.get("view") === "score") {
    try {
      const r = await fetch(outlookScoreUrl(), { cache: "no-store", signal: AbortSignal.timeout(2500) });
      return Response.json(await r.json(), { status: r.status, headers: { "cache-control": "no-store" } });
    } catch { return Response.json({ error: "Forward score unavailable" }, { status: 503 }); }
  }
  const asset = (new URL(req.url).searchParams.get("asset") || "SOL").slice(0, 32).toUpperCase();
  try { return Response.json(await getOutlook(asset), { headers: { "cache-control": "no-store" } }); }
  catch (e) { return Response.json({ error: e instanceof RangeError ? "Unsupported market" : "Forecast unavailable" }, { status: e instanceof RangeError ? 422 : 503 }); }
}
