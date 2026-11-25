import "server-only";
import crypto from "node:crypto";
/**
 * The secret behind API keys and sealed quotes. API_KEY_SECRET when set, else the alpha secret both origins already
 * share (the "api:" prefix keeps the two uses apart: a value made for one is never valid for the other).
 * null when neither is set: keys cannot be made then.
 */
export function apiSecret(): string | null {
  const s = (process.env.API_KEY_SECRET || process.env.ALPHA_SECRET || "").trim();
  return s.length >= 32 ? "api:" + s : null;
}
const local = crypto.randomBytes(32).toString("hex");
/** For sealing quotes: the shared secret, or on a server without one a secret of this process (quote and build run in the same worker). */
export const sealSecret = () => apiSecret() ?? "local:" + local;
