import { opsAllowed, reading } from "@/features/ops/server/engine";
export const dynamic = "force-dynamic";
/**
 * The ops engine (features/ops/server/engine.ts): every part of everytick on this host judged, grouped into
 * incidents with their cause, the change each most likely came from and how to undo it, and what the watchdog may
 * repair by itself. For operators: header x-ops-key = OPS_KEY (or ALPHA_SECRET). The watchdog reads it every minute.
 */
export async function GET(req: Request) {
  if (!opsAllowed(req)) return new Response("not found", { status: 404 });
  return Response.json(await reading(), { headers: { "cache-control": "no-store" } });
}
