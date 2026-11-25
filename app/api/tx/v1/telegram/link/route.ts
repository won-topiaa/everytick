import { addressOf, verifyEd25519 } from "@/features/points/server/auth";
import { signatureBytes, isWallet } from "@/features/botapi/model/key";
import { LINK_CODE, linkMessage } from "@/features/telegram/model/link";
import { link, takeLinkToken } from "@/features/telegram/server/db";
import { say } from "@/features/telegram/server/bot";
import { body, fail, ok } from "@/features/botapi/server/gate";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/** POST {code, wallet, signature}: the wallet signed linkMessage(wallet, code); the code came from the bot's /start. */
export async function POST(req: Request) {
  if (!allow("tg-link:" + clientIp(req), 1, 0.5, 6)) return fail("rate_limited", "Too many tries. Wait a minute.", 429);
  const b = await body<{ code?: unknown; wallet?: unknown; signature?: unknown }>(req, 4096);
  if (!b || typeof b.code !== "string" || !LINK_CODE.test(b.code) || !isWallet(b.wallet)) return fail("bad_request", "Open the link from the bot again.", 400);
  const who = addressOf(b.wallet), sig = signatureBytes(b.signature);
  if (!who || !sig || !verifyEd25519(new TextEncoder().encode(linkMessage(b.wallet, b.code)), sig, who.bytes)) return fail("not_your_wallet", "The signature is not this wallet's.", 401);
  const t = takeLinkToken(b.code);
  if (!t) return fail("not_found", "This link is used or older than 15 minutes. Send /start to the bot for a new one.", 404);
  link(t.chat, who.address, t.username);
  await say(t.chat, "Linked to " + who.address.slice(0, 4) + "…" + who.address.slice(-4) + ". Your wallet signs every trade from here.\n/help lists what I can do.");
  return ok({ linked: true, wallet: who.address });
}
