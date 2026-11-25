/**
 * The alpha pass: what lets a browser trade through our servers while the alpha is closed.
 *
 * The `et_alpha` cookie holds the person's token, and for a tester also a signature of it (HMAC with ALPHA_SECRET).
 * Any of our servers checks the signature without the waitlist database, so the standby answers the same as the
 * primary. The lock is on what goes through us — building and sending transactions, the RPC lane, Ask — not on
 * pages: those are cached at the CDN for everyone, and the page-side door (AlphaGate) only sends people to /alpha.
 *
 * On when ALPHA_SECRET is set on the server (32+ characters); ALPHA_GATE=0 turns it off. An explicitly enabled gate requires a usable key.
 */
import crypto from "node:crypto";
import { readCookie } from "../../../lib/cookies.ts";

const secret = () => (process.env.ALPHA_SECRET || "").trim();
export const gateOn = () => process.env.ALPHA_GATE === "1" || (process.env.ALPHA_GATE !== "0" && secret().length >= 32);

const sign = (token: string, key: string) => crypto.createHmac("sha256", key).update("tester:" + token).digest("base64url").slice(0, 32);

/** The cookie value: the token, and for a tester its signature. */
export function passValue(token: string, tester: boolean, key = secret()): string {
  return tester && key.length >= 32 ? token + "." + sign(token, key) : token;
}
/** The token inside a cookie value (with or without a signature). */
export const passToken = (value: string | null | undefined) => (value || "").split(".")[0] || null;
/** Whether a cookie value carries a valid tester signature. */
export function passOk(value: string | null | undefined, key = secret()): boolean {
  if (!value || key.length < 32) return false;
  const i = value.lastIndexOf(".");
  if (i <= 0) return false;
  const want = Buffer.from(sign(value.slice(0, i), key)), got = Buffer.from(value.slice(i + 1));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/** For a route that trades: null when the browser may go on, otherwise the answer to give it. */
export function alphaRefuse(req: Request): Response | null {
  if (!gateOn()) return null;
  if (secret().length < 32) return Response.json({ error: "Trading access is temporarily unavailable." }, { status: 503, headers: { "cache-control": "no-store" } });
  if (passOk(readCookie(req, "et_alpha"))) return null;
  return Response.json(
    { error: "Trading on everytick is open to alpha testers for now. Enter the code from your invite at everytick.xyz/alpha.", alpha: true },
    { status: 403, headers: { "cache-control": "no-store" } },
  );
}
