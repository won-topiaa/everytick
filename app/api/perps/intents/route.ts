import { NextRequest, NextResponse } from "next/server";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { readObjectBody } from "@/lib/server/request-body";
import { startServerIntentEngine } from "@/features/perps/server/intent-engine";
import { applySignedIntentMutation, readWalletIntents } from "@/features/perps/server/intents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function GET(req: NextRequest) {
  if (!allow("pintents-get:" + clientIp(req), 1, 4, 20)) {
    return NextResponse.json({ ok: false, error: "Too many requests." }, { status: 429 });
  }
  startServerIntentEngine();
  const owner = (req.nextUrl.searchParams.get("owner") || "").trim();
  if (!BASE58_RE.test(owner)) {
    return NextResponse.json({ ok: false, error: "Invalid wallet address." }, { status: 400 });
  }
  const snap = readWalletIntents(owner);
  return NextResponse.json({ ok: true, ...snap });
}

export async function POST(req: NextRequest) {
  if (!allow("pintents-post:" + clientIp(req), 1, 2, 10)) {
    return NextResponse.json({ ok: false, error: "Too many requests." }, { status: 429 });
  }
  startServerIntentEngine();
  try {
    const parsed = await readObjectBody<Record<string, unknown>>(req, 64 * 1024);
    const body = (parsed.ok ? parsed.value : null) as {
      owner?: string;
      ts?: number;
      delegatePub?: string;
      signature?: string;
      permit?: { owner: string; delegatePub: string; expiresAt: number; ownerSignature: string } | null;
      sessionBundle?: { secret: number[]; expiresAt: number } | null;
      action?: Record<string, unknown>;
    } | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ ok: false, error: "Invalid request body." }, { status: 400 });
    }
    const res = await applySignedIntentMutation({
      owner: String(body.owner || ""),
      ts: Number(body.ts || 0),
      delegatePub: String(body.delegatePub || ""),
      signature: String(body.signature || ""),
      permit: body.permit ?? null,
      sessionBundle: body.sessionBundle ?? null,
      action: (body.action || {}) as Record<string, unknown>,
    });
    return NextResponse.json(res, { status: res.ok ? 200 : 400 });
  } catch {
    return NextResponse.json({ ok: false, error: "Could not process intent update." }, { status: 500 });
  }
}
