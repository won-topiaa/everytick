/**
 * GMX builder fee, the treasury's side (features/perps/server/venuetrade/gmxbuilder.ts).
 * GET: where it stands (public: it is all on chain). POST {action: "setup" | "claim", wallet, mint?}: an unsigned
 * transaction for the treasury wallet to sign; refused for any other wallet.
 */
import { NextResponse } from "next/server";
import { builderStatus, claimTx, setupTx } from "@/features/perps/server/venuetrade/gmxbuilder";
import { redact } from "@/lib/server/rpc";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { readObjectBody } from "@/lib/server/request-body";

// errors reach the browser: an RPC failure can carry an endpoint and its key, so they are redacted
const say = (e: unknown) => redact((e as Error)?.message || "Something failed.").slice(0, 300);

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!allow("tx-gmx-b-get:" + clientIp(req), 1, 2, 10)) return NextResponse.json({ error: "rate limited" }, { status: 429 });
  try { return NextResponse.json(await builderStatus(), { headers: { "cache-control": "no-store" } }); }
  catch (e) { return NextResponse.json({ error: say(e) }, { status: 502 }); }
}

export async function POST(req: Request) {
  if (!allow("tx-gmx-b-post:" + clientIp(req), 1, 0.5, 4)) return NextResponse.json({ ok: false, message: "Too many requests." }, { status: 429 });
  const parsed = await readObjectBody<{ action?: string; wallet?: string; mint?: string }>(req, 32 * 1024);
  const b = parsed.ok ? parsed.value : null;
  if (!b?.wallet) return NextResponse.json({ ok: false, message: "No wallet." }, { status: 400 });
  try {
    if (b.action === "setup") { const r = await setupTx(b.wallet); return NextResponse.json(r ? { ok: true, ...r } : { ok: true, done: true }); }
    if (b.action === "claim" && b.mint) return NextResponse.json({ ok: true, ...(await claimTx(b.wallet, b.mint)) });
    return NextResponse.json({ ok: false, message: "Unknown action." }, { status: 400 });
  } catch (e) { return NextResponse.json({ ok: false, message: say(e) }); }
}
