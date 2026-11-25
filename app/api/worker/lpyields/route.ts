import { lpYields } from "@/features/earn/server/lpyields";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/** Solana liquidity pools and what providing to them has paid (features/earn/model/lpyields.ts). */
export async function GET(req: Request) {
  if (!allow("lpy:" + clientIp(req), 1, 2, 10)) return Response.json({ error: "rate limited" }, { status: 429 });
  return Response.json(await lpYields(), { headers: { "cache-control": "public, max-age=300" } });
}
