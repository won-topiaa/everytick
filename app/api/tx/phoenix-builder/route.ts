/**
 * Everytick's builder fee on Phoenix, the treasury's side (features/perps/server/phoenixbuilder.ts).
 * GET: where it stands (public: it is all on chain). POST {wallet}: an unsigned transaction for the treasury wallet
 * to sign; refused for any other wallet.
 */
import { NextResponse } from "next/server";
import { phoenixBuilderStatus, phoenixBuilderTx } from "@/features/perps/server/phoenixbuilder";
import { redact } from "@/lib/server/rpc";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { readObjectBody } from "@/lib/server/request-body";

const say = (e: unknown) => redact((e as Error)?.message || "Something failed.").slice(0, 300);
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!allow("tx-phx-b-get:" + clientIp(req), 1, 2, 10)) return NextResponse.json({ error: "rate limited" }, { status: 429 });
  try { return NextResponse.json(await phoenixBuilderStatus(), { headers: { "cache-control": "no-store" } }); }
  catch (e) { return NextResponse.json({ error: say(e) }, { status: 502 }); }
}

export async function POST(req: Request) {
  if (!allow("tx-phx-b-post:" + clientIp(req), 1, 0.5, 4)) return NextResponse.json({ ok: false, message: "Too many requests." }, { status: 429 });
  const parsed = await readObjectBody<{ wallet?: string }>(req, 32 * 1024);
  const b = parsed.ok ? parsed.value : null;
  if (!b?.wallet) return NextResponse.json({ ok: false, message: "No wallet." }, { status: 400 });
  try { const r = await phoenixBuilderTx(b.wallet); return NextResponse.json(r ? { ok: true, ...r } : { ok: true, done: true }); }
  catch (e) { return NextResponse.json({ ok: false, message: say(e) }); }
}
