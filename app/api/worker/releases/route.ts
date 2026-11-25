import { releases } from "@/features/asset/server/releases";
import { cachedJson } from "@/lib/server/memo";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { ROLE } from "@/lib/server/role";
export const dynamic = "force-dynamic";

/** Upcoming US data releases, what each published before, and how BTC, the S&P 500 and the Nasdaq 100 moved after past ones. */
export async function GET(req: Request) {
  if (!allow("releases:" + clientIp(req), 1, 2, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  // the trading process does no outside fetching; when it stands in for the worker this view is simply unavailable
  if (ROLE === "web") return Response.json({ error: "unavailable" }, { status: 503 });
  try {
    return await cachedJson("releases", 20_000, async () => { const body = await releases(); if (!body) throw new Error("no schedule"); return body; });
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503 });
  }
}
