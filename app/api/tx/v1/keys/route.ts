import { alphaRefuse } from "@/features/points/server/alphapass";
import { verifyEd25519, addressOf } from "@/features/points/server/auth";
import { isWallet, issuedSecOf, keyMessage, makeKey, signatureBytes, KEY_DAYS } from "@/features/botapi/model/key";
import { body, fail, ok } from "@/features/botapi/server/gate";
import { apiSecret } from "@/lib/server/apisecret";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

/** GET ?wallet= → the message to sign, with the time in it. */
export async function GET(req: Request) {
  if (!allow("v1:keys-get:" + clientIp(req), 1, 2, 10)) return fail("rate_limited", "Too many requests.", 429);
  const wallet = new URL(req.url).searchParams.get("wallet");
  if (!isWallet(wallet)) return fail("bad_request", "Give the wallet's public address as ?wallet=.", 400);
  const issuedAt = new Date().toISOString();
  return ok({ wallet, issuedAt, message: keyMessage(wallet, issuedAt), validForSeconds: 300 });
}

/** POST {wallet, issuedAt, signature} → {key, wallet, expiresAt}. The signature is over the message GET gave. */
export async function POST(req: Request) {
  if (alphaRefuse(req)) return fail("alpha_closed", "While the alpha is closed, keys are made in the wallet sheet on everytick.xyz by an alpha tester.", 403);
  if (!allow("v1:keys:" + clientIp(req), 1, 0.2, 5)) return fail("rate_limited", "Too many keys asked for. Try again in a minute.", 429);
  const secret = apiSecret();
  if (!secret) return fail("not_set_up", "API keys are not switched on on this server yet.", 503);
  const b = await body<{ wallet?: unknown; issuedAt?: unknown; signature?: unknown }>(req, 4096);
  if (!b || !isWallet(b.wallet)) return fail("bad_request", "Send {wallet, issuedAt, signature}.", 400);
  const now = Date.now();
  const issuedSec = issuedSecOf(b.issuedAt, now);
  if (issuedSec == null) return fail("bad_request", "issuedAt must be the time from GET /keys, used within five minutes.", 400);
  const sig = signatureBytes(b.signature), who = addressOf(b.wallet);
  if (!sig || !who) return fail("bad_request", "The signature must be 64 bytes, in base58 or base64.", 400);
  if (!verifyEd25519(new TextEncoder().encode(keyMessage(b.wallet, b.issuedAt as string)), sig, who.bytes)) return fail("not_your_wallet", "The signature is not this wallet's over the message from GET /keys.", 401);
  const key = makeKey(who.address, issuedSec, secret);
  return ok({ key, wallet: who.address, expiresAt: new Date((issuedSec + KEY_DAYS * 86_400) * 1000).toISOString() });
}
