/**
 * Everytick's builder fee on Phoenix, the treasury's side (features/perps/server/phoenixbuilder.ts).
 * GET: where it stands (public: it is all on chain). POST {wallet}: an unsigned transaction for the treasury wallet
 * to sign; refused for any other wallet.
 */
import { NextResponse } from "next/server";
import { phoenixBuilderStatus, phoenixBuilderTx } from "@/features/perps/server/phoenixbuilder";
import { redact } from "@/lib/server/rpc";

const say = (e: unknown) => redact((e as Error)?.message || "Something failed.").slice(0, 300);
export const dynamic = "force-dynamic";

export async function GET() {
  try { return NextResponse.json(await phoenixBuilderStatus(), { headers: { "cache-control": "no-store" } }); }
  catch (e) { return NextResponse.json({ error: say(e) }, { status: 502 }); }
}

export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { wallet?: string } | null;
  if (!b?.wallet) return NextResponse.json({ ok: false, message: "No wallet." }, { status: 400 });
  try { const r = await phoenixBuilderTx(b.wallet); return NextResponse.json(r ? { ok: true, ...r } : { ok: true, done: true }); }
  catch (e) { return NextResponse.json({ ok: false, message: say(e) }); }
}
