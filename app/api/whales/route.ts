import { whales } from "@/features/perps/server/whales";
import { cachedJson } from "@/lib/server/memo";
import { live, matchSymbol } from "@/features/perps/server/live";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!allow("whales:" + clientIp(req), 1, 4, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  // ?only=events: the large moves on every market and nothing else, for the alerts and the Traders block (5 kB where
  // the whole view is 47 to 65 kB)
  if (new URL(req.url).searchParams.get("only") === "events") return cachedJson("whales:events", 1000, () => { const v = whales().view(null); return { allEvents: v.allEvents, updated: v.updated }; });
  const raw = new URL(req.url).searchParams.get("symbol");
  const symbol = raw ? matchSymbol(raw) : null;
  if (raw && !live().list().some((m) => m.symbol === symbol)) return Response.json({ error: "unknown market" }, { status: 404 });
  return cachedJson("whales:" + (symbol || ""), 1000, () => whales().view(symbol));
}
