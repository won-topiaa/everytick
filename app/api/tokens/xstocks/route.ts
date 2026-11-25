import { xstocks } from "@/features/spot/server/tokens";
import { cachedJson } from "@/lib/server/memo";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/** Tokenized stocks (spot) for the equity perps we list: { rows: { NVDA: Token, … } }. */
export async function GET(req: Request) {
  if (!allow("tokens:" + clientIp(req), 2, 6, 30)) return Response.json({ error: "rate limited" }, { status: 429 });
  return cachedJson("xstocks", 5000, () => xstocks());
}
