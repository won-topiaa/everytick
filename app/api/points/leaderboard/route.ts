import { leaderboard } from "@/features/points/server/db";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const rows = leaderboard(50).map((row, index) => ({
    rank: index + 1,
    wallet: row.pubkey.slice(0, 4) + "…" + row.pubkey.slice(-4),
    points: row.points,
  }));
  return Response.json({ rows });
}
