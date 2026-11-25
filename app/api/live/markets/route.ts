import { live } from "@/features/perps/server/live";
import { cachedJson } from "@/lib/server/memo";
import { slimOf } from "@/features/perps/model/marks";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  try {
    const hub = live();
    await hub.ensureStats().catch(() => undefined);
    // list() seals the snapshot when the shared response is rebuilt.
    // ?slim=1: only the numbers that move, a short row a market (features/perps/model/marks.ts)
    if (new URL(req.url).searchParams.get("slim") === "1") return await cachedJson("markets-slim", 250, () => ({ rows: slimOf(hub.list()), at: Date.now() }));
    return await cachedJson("markets", 250, () => ({ markets: hub.list(), ready: hub.ready }));
  } catch {
    return Response.json({ markets: [], ready: false }, { status: 503 });
  }
}
