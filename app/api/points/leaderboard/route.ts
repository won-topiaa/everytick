import { allow, clientIp } from "@/lib/server/ratelimit";
import { leaderboard } from "@/features/points/server/db";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!allow("plead:" + clientIp(req), 1, 2, 12)) return Response.json({ error: "rate limited" }, { status: 429 });
  const rows = leaderboard(50).map((row, index) => ({
    rank: index + 1,
    wallet: row.pubkey.slice(0, 4) + "…" + row.pubkey.slice(-4),
    points: row.points,
  }));
  return Response.json({ rows });
}
