import { allow, clientIp } from "@/lib/server/ratelimit";
import { ROLE, WORKER_URL } from "@/lib/server/role";
import { decisionApi } from "@/features/scout/server/decisionApi";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  if (!allow("scout-decision:" + clientIp(req), 1, 1, 12)) return Response.json({ error: "Rate limited" }, { status: 429 });
  if (ROLE === "web") {
    const u = new URL(req.url);
    try {
      const r = await fetch(WORKER_URL + u.pathname + u.search, { cache: "no-store", signal: AbortSignal.timeout(8000) });
      return new Response(await r.arrayBuffer(), { status: r.status, headers: { "content-type": r.headers.get("content-type") || "application/json", "cache-control": "private, no-store" } });
    } catch { return Response.json({ error: "Source unavailable" }, { status: 503 }); }
  }
  return decisionApi(req, null);
}
