/**
 * Keys for the trading API (/api/tx/v1): what lets a program ask us for quotes and unsigned transactions.
 *
 * A key never moves money. The server only builds transactions for the key's own wallet, and only that wallet's
 * private key can sign them; so a leaked key costs a rate limit, not funds. That is why a key needs no store and no
 * revocation list: it is the wallet and the time it was made, sealed with a server secret (HMAC). Any of our origins
 * checks it without a database, so the standby answers a bot exactly as the primary does.
 */
import crypto from "node:crypto";

export const KEY_DAYS = 90;
/** how far the time in a signed key request may be from the server's clock */
export const ISSUE_SKEW_MS = 5 * 60_000;
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DOMAIN = "everytick-api-key:v1:";

/** The text the wallet signs to make a key. It says what the key can and cannot do, in the wallet's own window. */
export function keyMessage(wallet: string, issuedAt: string): string {
  return [
    "Make an everytick API key.",
    "",
    "Wallet: " + wallet,
    "Issued at: " + issuedAt,
    "",
    "A program holding this key can ask everytick for quotes and for transactions for this wallet.",
    "It cannot move funds: every transaction still needs this wallet's signature.",
    "The key ends after " + KEY_DAYS + " days.",
  ].join("\n");
}

const mac = (wallet: string, issuedSec: number, secret: string) =>
  crypto.createHmac("sha256", secret).update(DOMAIN + wallet + ":" + issuedSec).digest("base64url").slice(0, 32);

export function makeKey(wallet: string, issuedSec: number, secret: string): string {
  return "etk_" + wallet + "_" + issuedSec + "_" + mac(wallet, issuedSec, secret);
}

export type KeyRead = { ok: true; wallet: string; issuedSec: number; expiresSec: number } | { ok: false; code: "no_key" | "bad_key" | "expired_key"; message: string };

export function readKey(key: string | null | undefined, secret: string, nowMs: number): KeyRead {
  if (!key) return { ok: false, code: "no_key", message: "Send your key as Authorization: Bearer etk_…" };
  const m = /^etk_([1-9A-HJ-NP-Za-km-z]{32,44})_(\d{9,11})_([A-Za-z0-9_-]{32})$/.exec(key.trim());
  if (!m || !secret) return { ok: false, code: "bad_key", message: "This key is not one of ours. Make a new one in the wallet sheet." };
  const wallet = m[1], issuedSec = Number(m[2]);
  const want = Buffer.from(mac(wallet, issuedSec, secret)), got = Buffer.from(m[3]);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return { ok: false, code: "bad_key", message: "This key is not one of ours. Make a new one in the wallet sheet." };
  const expiresSec = issuedSec + KEY_DAYS * 86_400;
  if (issuedSec * 1000 > nowMs + ISSUE_SKEW_MS) return { ok: false, code: "bad_key", message: "This key is not one of ours. Make a new one in the wallet sheet." };
  if (expiresSec * 1000 <= nowMs) return { ok: false, code: "expired_key", message: "This key has ended. Make a new one; it takes one signature." };
  return { ok: true, wallet, issuedSec, expiresSec };
}

/** The key from a request's headers: Authorization: Bearer …, or X-API-Key. */
export function keyFrom(headers: { get(name: string): string | null }): string | null {
  const auth = headers.get("authorization") || "";
  const b = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  return b ? b[1] : (headers.get("x-api-key") || "").trim() || null;
}

/** Whether a key request's time is close enough to now; returns its seconds when it is. */
export function issuedSecOf(issuedAt: unknown, nowMs: number): number | null {
  if (typeof issuedAt !== "string" || issuedAt.length > 40) return null;
  const t = Date.parse(issuedAt);
  if (!Number.isFinite(t) || Math.abs(t - nowMs) > ISSUE_SKEW_MS) return null;
  return Math.floor(t / 1000);
}

export const isWallet = (s: unknown): s is string => typeof s === "string" && WALLET.test(s);

/** A signature sent as base58 (what Solana tools print) or base64 (what a browser's btoa gives). */
export function signatureBytes(s: unknown): Uint8Array | null {
  if (typeof s !== "string" || s.length > 200) return null;
  if (/^[1-9A-HJ-NP-Za-km-z]{86,90}$/.test(s)) {
    const b = base58(s);
    if (b && b.length === 64) return b;
  }
  try { const b = Buffer.from(s, "base64"); return b.length === 64 ? new Uint8Array(b) : null; } catch { return null; }
}

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(s: string): Uint8Array | null {
  let n = 0n;
  for (const ch of s) { const i = ALPHABET.indexOf(ch); if (i < 0) return null; n = n * 58n + BigInt(i); }
  const out: number[] = [];
  while (n > 0n) { out.push(Number(n % 256n)); n /= 256n; }
  for (const ch of s) { if (ch !== "1") break; out.push(0); }
  return new Uint8Array(out.reverse());
}
