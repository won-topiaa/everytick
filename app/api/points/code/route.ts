import { allow, clientIp } from "@/lib/server/ratelimit";
import { readObjectBody } from "@/lib/server/request-body";
import { claimCode } from "@/features/points/server/db";
import { sessionFrom } from "@/features/points/server/http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request) {
  if (!allow("pcode:" + clientIp(req), 1, 0.5, 5)) return Response.json({ ok: false, message: "Too many requests." }, { status: 429 });
  const pubkey = sessionFrom(req);
  if (!pubkey) return Response.json({ ok: false, message: "Sign in first." }, { status: 401 });
  const parsed = await readObjectBody<{ code?: string }>(req, 8 * 1024);
  const body = parsed.ok ? parsed.value : {};
  const result = claimCode(pubkey, String(body.code || ""));
  return Response.json(result, { status: result.ok ? 200 : 400 });
}
