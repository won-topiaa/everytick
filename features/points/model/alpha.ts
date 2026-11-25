/**
 * Closed alpha: a waitlist where the first people to confirm their email get a seat.
 *
 * Pure rules (tested): what counts as one email address, who is in and who waits. A seat number is the order in
 * which addresses were confirmed, never the order of sign-up — an address nobody opened a mail for holds nothing.
 */
export const ALPHA_SEATS = 200;

/** A plausible address, lower-cased and trimmed; null when it is not one. Deliverability is the mail's job. */
export function cleanEmail(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const e = input.trim().toLowerCase();
  if (e.length > 254 || !/^[a-z0-9._%+-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(e)) return null;
  if (e.includes("..") || e.startsWith(".") || e.split("@")[0].endsWith(".")) return null;
  return e;
}
/**
 * One person, one seat: the key an address is counted under. Gmail ignores dots and anything after "+", so
 * a.b+x@gmail.com and ab@gmail.com are the same mailbox; "+tag" is dropped everywhere (every large provider
 * treats it as an alias).
 */
export function emailKey(email: string): string {
  const [local, domain] = email.split("@");
  const d = domain === "googlemail.com" ? "gmail.com" : domain;
  let l = local.split("+")[0];
  if (d === "gmail.com") l = l.replace(/\./g, "");
  return l + "@" + d;
}
export type AlphaState = "unconfirmed" | "tester" | "waiting";
export interface AlphaStatus { state: AlphaState; seat: number | null; /** place in the queue behind the testers, from 1 */ queue: number | null }
/** seat: order of confirmation (1-based) or null when the mail's link was never opened. */
export function alphaStatus(seat: number | null, seats = ALPHA_SEATS): AlphaStatus {
  if (seat == null) return { state: "unconfirmed", seat: null, queue: null };
  return seat <= seats ? { state: "tester", seat, queue: null } : { state: "waiting", seat, queue: seat - seats };
}
export const seatsLeft = (confirmed: number, seats = ALPHA_SEATS) => Math.max(0, seats - confirmed);
/** X handle as people type it: with or without @, or a profile link. */
export function cleanHandle(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const m = /^(?:https?:\/\/(?:www\.)?(?:x|twitter)\.com\/)?@?([A-Za-z0-9_]{1,15})\/?$/.exec(input.trim());
  return m ? m[1] : null;
}

// ── invite codes ──────────────────────────────────────────────────────────────────
// A tester's code: 8 characters from an alphabet without look-alikes (no I, L, O, U), shown as ET-XXXX-XXXX.
// 32^8 ≈ 1.1 trillion codes; tries are limited per network, so guessing one is out of reach.
const CODE_ABC = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** A new code from 8 random bytes. */
export function makeCode(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < 8; i++) s += CODE_ABC[bytes[i] & 31];
  return s;
}
/** What a person typed, read the way they meant it: case, spaces, dashes, the ET- prefix and look-alikes forgiven. */
export function cleanCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let s = input.toUpperCase().replace(/[\s_-]/g, "");
  if (s.startsWith("ET") && s.length === 10) s = s.slice(2);
  s = s.replace(/[IL]/g, "1").replace(/O/g, "0").replace(/U/g, "V");
  return /^[0-9A-HJKMNP-TV-Z]{8}$/.test(s) ? s : null;
}
export const showCode = (code: string) => "ET-" + code.slice(0, 4) + "-" + code.slice(4);

/** When an already-known address submits the form again: which mail to re-queue (10 min cooldown), or null. */
export function requeueColumn(
  row: { seat: number | null; confirm_mail: string; seat_mail: string; next_try: number },
  now: number,
  cooldownMs = 10 * 60_000,
): "confirm_mail" | "seat_mail" | null {
  if (now - row.next_try <= cooldownMs) return null;
  if (row.seat == null) return row.confirm_mail !== "queued" ? "confirm_mail" : null;
  return row.seat_mail !== "queued" ? "seat_mail" : null;
}

/** Redact the local part of an email address for server logs (`*@domain`). */
export const maskEmailDomain = (email: string) => (email.includes("@") ? "*@" + email.slice(email.indexOf("@") + 1) : "unknown");
