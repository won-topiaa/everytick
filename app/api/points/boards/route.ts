import { readObjectBody } from "@/lib/server/request-body";
import { boardsOf, saveBoards } from "@/features/os/server/boards";
import { sessionFrom } from "@/features/points/server/http";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * A signed-in wallet's boards (features/os/model/sync.ts). Under /api/points/ because that path already carries
 * the wallet's session and is the one the CDN lets a POST through to.
 */
export async function GET(req: Request) {
  const wallet = sessionFrom(req);
  if (!wallet) return Response.json({ signedIn: false });
  return Response.json({ signedIn: true, wallet, boards: boardsOf(wallet) }, { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  if (!allow("boards:" + clientIp(req), 1, 1, 12)) return Response.json({ error: "rate limited" }, { status: 429 });
  const wallet = sessionFrom(req);
  if (!wallet) return Response.json({ signedIn: false }, { status: 401 });
  const input = await readObjectBody<{ boards?: unknown; removed?: unknown }>(req, 1_500_000);
  if (!input.ok) return Response.json({ error: input.status === 413 ? "too large" : "bad request" }, { status: input.status });
  const body = input.value;
  const { refused } = saveBoards(wallet, Array.isArray(body.boards) ? body.boards : [], Array.isArray(body.removed) ? (body.removed as { id: string; at: number }[]) : []);
  return Response.json({ signedIn: true, wallet, refused, boards: boardsOf(wallet) }, { headers: { "cache-control": "no-store" } });
}
