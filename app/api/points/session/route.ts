import { readObjectBody } from "@/lib/server/request-body";
import { addressOf, signInMessage, verifyEd25519 } from "@/features/points/server/auth";
import { bindReferral, openSession, takeNonce } from "@/features/points/server/db";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { readCookie, sessionCookie } from "@/features/points/server/http";
import { syncWallet } from "@/features/points/server/sync";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request) {
  if (!allow("signin:" + clientIp(req), 1, 2, 20)) return Response.json({ ok: false, message: "Try again shortly." }, { status: 429 });
  const input = await readObjectBody<{ address?: string; message?: string; signature?: string }>(req, 4096);
  if (!input.ok) return Response.json({ ok: false, message: "Invalid sign-in request." }, { status: input.status });
  const body = input.value;
  const wallet = addressOf(String(body?.address || ""));
  const message = String(body?.message || "");
  const signature = Buffer.from(String(body?.signature || ""), "base64");
  if (!wallet || !message || signature.length !== 64) return Response.json({ ok: false, message: "Sign in again." }, { status: 400 });
  const nonce = message.match(/Nonce: ([a-z0-9]+)/)?.[1] || "";
  const issued = message.match(/Issued at: (.+)/)?.[1] || "";
  if (!/^[0-9a-f]{32}$/.test(nonce) || message !== signInMessage(wallet.address, nonce, issued)) {
    return Response.json({ ok: false, message: "That sign-in expired. Try again." }, { status: 400 });
  }
  const bytes = new TextEncoder().encode(message);
  if (!verifyEd25519(bytes, new Uint8Array(signature), wallet.bytes)) {
    return Response.json({ ok: false, message: "The signature did not match this wallet." }, { status: 400 });
  }
  if (!takeNonce(wallet.address, nonce, issued)) return Response.json({ ok: false, message: "That sign-in expired. Try again." }, { status: 400 });
  const code = readCookie(req, "et_ref");
  const bound = code ? bindReferral(wallet.address, code) : null;
  const session = openSession(wallet.address);
  await syncWallet(wallet.address).catch(() => undefined);
  return Response.json({ ok: true, bound: bound?.ok === true }, { headers: { "cache-control": "no-store", "set-cookie": sessionCookie(session.token) } });
}
