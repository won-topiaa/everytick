import { tripsFor, weekFor, whatIfFor } from "@/features/scout/server/record";
import { whatIfWords } from "@/features/scout/model/record";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

/**
 * A wallet's own trading, as trips (GET /api/agent/record?authority=<wallet>): what the ticket's line, the Record
 * block and the board's ideas are counted from, in the browser, with features/scout/model/record.ts.
 * With &stop=2 it answers the what-if (every trip replayed with a 2% stop against our bars); with &week=1, the week's review.
 * The fills are public chain data read from the venue by address; nothing is stored here.
 */
export async function GET(req: Request) {
  const url = new URL(req.url), authority = url.searchParams.get("authority") || "", stop = Number(url.searchParams.get("stop") || 0);
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(authority)) return Response.json({ error: "authority" }, { status: 400 });
  if (!allow("record:" + clientIp(req), 2, 1, 20)) return Response.json({ error: "rate limited" }, { status: 429, headers: { "cache-control": "no-store" } });
  try {
    if (stop > 0) {
      if (!(stop >= 0.2 && stop <= 50)) return Response.json({ error: "stop" }, { status: 400 });
      const w = await whatIfFor(authority, stop);
      return Response.json({ whatIf: w, words: whatIfWords(w) }, { headers: { "cache-control": "no-store" } });
    }
    // &week=1: the week's review (the counts, and Scout's three sentences when the model answers)
    if (url.searchParams.get("week")) return Response.json(await weekFor(authority, url.searchParams.get("lang") === "ko" ? "ko" : "en"), { headers: { "cache-control": "no-store" } });
    const trips = await tripsFor(authority);
    return Response.json({ trips: trips.slice(-600), time: Math.floor(Date.now() / 1000) }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "busy" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
