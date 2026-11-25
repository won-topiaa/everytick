export const dynamic = "force-dynamic";
/** The news front moved to the worker, where its engine runs (app/api/worker/news/front). A page loaded before that still asks here. */
export function GET(req: Request) {
  return new Response(null, { status: 307, headers: { location: new URL("/api/worker/news/front", req.url).pathname, "cache-control": "public, max-age=300" } });
}
