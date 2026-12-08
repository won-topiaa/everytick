import { allow, clientIp } from "@/lib/server/ratelimit";
import { matchesSecret } from "@/lib/server/secret";
import { exportLedger } from "@/features/points/server/db";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!allow("pexp:" + clientIp(req), 1, 0.5, 4)) return Response.json({ error: "rate limited" }, { status: 429 });
  const key = process.env.POINTS_ADMIN_KEY || "";
  if (!matchesSecret(req.headers.get("x-points-admin"), key)) return new Response(null, { status: 404 });
  const format = new URL(req.url).searchParams.get("format") === "csv" ? "csv" : "json";
  const rows = exportLedger() as Record<string, unknown>[];
  if (format === "json") return Response.json({ rows }, { headers: { "cache-control": "private, no-store" } });
  const header = ["id", "pubkey", "epoch", "kind", "points", "usd", "market", "fill_id", "source_wallet", "note", "created_at"];
  const lines = [header.join(",")];
  for (const row of rows) {
    lines.push(header.map((key) => JSON.stringify(row[key] ?? "")).join(","));
  }
  return new Response(lines.join("\n"), { headers: { "content-type": "text/csv", "cache-control": "private, no-store" } });
}
