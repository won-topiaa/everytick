import { claimCode } from "@/features/points/server/db";
import { sessionFrom } from "@/features/points/server/http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request) {
  const pubkey = sessionFrom(req);
  if (!pubkey) return Response.json({ ok: false, message: "Sign in first." }, { status: 401 });
  const body = await req.json().catch(() => ({})) as { code?: string };
  const result = claimCode(pubkey, String(body.code || ""));
  return Response.json(result, { status: result.ok ? 200 : 400 });
}
