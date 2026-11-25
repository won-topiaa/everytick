import { venuesBoard } from "@/features/perps/server/venues";
import { cachedJson } from "@/lib/server/memo";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

/** Every Solana perp venue we can read, market by market: price, funding, open interest, volume. */
export async function GET(req: Request) {
  if (!allow("venues:" + clientIp(req), 2, 4, 30)) return Response.json({ error: "rate limited" }, { status: 429 });
  try { return await cachedJson("venues", 2000, () => venuesBoard()); }
  catch { return Response.json({ error: "unavailable" }, { status: 503 }); }
}
