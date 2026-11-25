/**
 * A sealed quote: our fee cannot be taken out of a swap between the quote and the transaction.
 *
 * The transaction is built from the quote the caller sends back, and the fee (how many lamports, to which treasury)
 * is part of that quote. Unsealed, a caller could delete it or shrink the amount it is worked from, and the swap
 * would go through us for nothing. So the quote carries an HMAC of everything in it, over a canonical form (keys
 * sorted) so a bot in any language can pass it back as it came, and the build refuses one that changed or is old.
 */
import crypto from "node:crypto";

/** JSON with every object's keys sorted, so the same value always gives the same text. */
export function stableJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return "[" + v.map(stableJson).join(",") + "]";
  const o = v as Record<string, unknown>;
  return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + stableJson(o[k])).join(",") + "}";
}

const DOMAIN = "everytick-quote:v1:";
const macOf = (body: Record<string, unknown>, secret: string) => crypto.createHmac("sha256", secret).update(DOMAIN + stableJson(body)).digest("base64url").slice(0, 32);

/** The quote with `sealedAt` and `seal` added. */
export function sealQuote<T extends object>(q: T, secret: string, nowMs: number): T & { sealedAt: number; seal: string } {
  const body: Record<string, unknown> = { ...(q as Record<string, unknown>), sealedAt: nowMs };
  delete body.seal;
  return { ...(body as T & { sealedAt: number }), seal: macOf(body, secret) };
}

export type SealCheck = { ok: true } | { ok: false; code: "unsealed_quote" | "changed_quote" | "stale_quote"; message: string };

export function checkSeal(q: unknown, secret: string, nowMs: number, maxAgeMs: number): SealCheck {
  if (!q || typeof q !== "object" || Array.isArray(q)) return { ok: false, code: "unsealed_quote", message: "Send back the quote exactly as it came from the quote call." };
  const { seal, ...body } = q as Record<string, unknown>;
  if (typeof seal !== "string" || typeof body.sealedAt !== "number") return { ok: false, code: "unsealed_quote", message: "Send back the quote exactly as it came from the quote call." };
  const want = Buffer.from(macOf(body, secret)), got = Buffer.from(seal);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return { ok: false, code: "changed_quote", message: "The quote was changed after it was made. Ask for a new one and send it back as it is." };
  if (nowMs - (body.sealedAt as number) > maxAgeMs || (body.sealedAt as number) > nowMs + 60_000) return { ok: false, code: "stale_quote", message: "The quote is too old. Ask for a new one." };
  return { ok: true };
}
