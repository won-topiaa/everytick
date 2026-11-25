import { board } from "@/features/asset/server/options";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!allow("board:" + clientIp(req), 1, 5, 20)) return Response.json({ error: "slow down" }, { status: 429 });
  try {
    return Response.json(await board(), { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ rows: [], loading: [] }, { status: 503 });
  }
}
