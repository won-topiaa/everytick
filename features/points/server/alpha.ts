/**
 * Closed alpha waitlist: storage, manual operator approval, and invite mail delivery.
 *
 * Lives in the points database (one file on the primary host; the routes are under /api/points/, which the CDN
 * sends there for every method). An address is stored once, under the key that makes aliases one person.
 *
 * Sign-ups are stored in pending state without sending any automatic email. Emails (with a unique invite code
 * and one-click login link) are sent ONLY when the operator explicitly approves an address via
 * POST /api/points/alpha/invite (or the server CLI).
 */
import "server-only";
import crypto from "node:crypto";
import { db } from "./db";
import { ALPHA_SEATS, alphaStatus, cleanCode, cleanEmail, emailKey, makeCode, maskEmailDomain, seatsLeft, showCode, type AlphaStatus } from "@/features/points/model/alpha";
import { gateOn, passToken, passValue } from "./alphapass";

const SITE = (process.env.SITE_URL || "https://everytick.xyz").replace(/\/$/, "");
const FROM = process.env.ALPHA_FROM || "everytick <alpha@everytick.xyz>";
const KEY = () => (process.env.RESEND_API_KEY || "").trim();
export const SEATS = Math.max(1, Math.min(100_000, Number(process.env.ALPHA_SEATS ?? ALPHA_SEATS)));
/** When on, trading through us needs a tester's pass (./alphapass.ts): on once ALPHA_SECRET is set on the server. */
export const GATE = gateOn();

let ready = false;
function table() {
  const d = db();
  if (!ready) {
    d.exec(`CREATE TABLE IF NOT EXISTS alpha_waitlist (
      key TEXT PRIMARY KEY, email TEXT NOT NULL, created_at INTEGER NOT NULL, token TEXT NOT NULL UNIQUE,
      confirmed_at INTEGER, seat INTEGER UNIQUE, handle TEXT, wallet TEXT, ref TEXT, ip TEXT,
      confirm_mail TEXT NOT NULL DEFAULT 'none', seat_mail TEXT NOT NULL DEFAULT 'none', tries INTEGER NOT NULL DEFAULT 0, next_try INTEGER NOT NULL DEFAULT 0
    ); CREATE INDEX IF NOT EXISTS alpha_seat ON alpha_waitlist(seat);
    CREATE TABLE IF NOT EXISTS alpha_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);`);
    const cols = (d.prepare("PRAGMA table_info(alpha_waitlist)").all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes("code")) d.exec("ALTER TABLE alpha_waitlist ADD COLUMN code TEXT; CREATE UNIQUE INDEX IF NOT EXISTS alpha_code ON alpha_waitlist(code);");
    ready = true;
  }
  return d;
}
interface Row { code?: string | null; key: string; email: string; created_at: number; token: string; confirmed_at: number | null; seat: number | null; handle: string | null; wallet: string | null; confirm_mail: string; seat_mail: string; tries: number; next_try: number }
const hashIp = (ip: string) => crypto.createHash("sha256").update("et-alpha:" + ip).digest("hex").slice(0, 16);

export function alphaCounts() {
  // Drain only operator-approved seat_mail entries that are queued
  if (KEY() && !timer) kick();
  const r = table().prepare("SELECT COUNT(*) AS joined, COUNT(seat) AS confirmed FROM alpha_waitlist").get() as { joined: number; confirmed: number };
  return { seats: SEATS, confirmed: r.confirmed, left: seatsLeft(r.confirmed, SEATS), joined: r.joined, gate: gateOn(), mail: false };
}

/** For ops checks: only tracks operator-approved invite mails (seat_mail). */
export function alphaMailState() {
  const r = table().prepare("SELECT SUM(CASE WHEN seat_mail = 'queued' THEN 1 ELSE 0 END) AS queued, SUM(CASE WHEN seat_mail = 'failed' AND next_try > ? THEN 1 ELSE 0 END) AS failed FROM alpha_waitlist").get(Date.now() - 86_400_000) as { queued: number | null; failed: number | null };
  return { gate: gateOn(), mailKey: !!KEY(), queued: r.queued || 0, failed: r.failed || 0 };
}

/**
 * Signs an address up to the waitlist in pending state.
 * Never queues or sends any email automatically — emails go out ONLY after explicit operator approval.
 */
export function alphaJoin(email: string, extra: { handle?: string | null; wallet?: string | null; ref?: string | null; ip: string }): { fresh: boolean; status: AlphaStatus } {
  const d = table(), key = emailKey(email), now = Date.now();
  const had = d.prepare("SELECT * FROM alpha_waitlist WHERE key = ?").get(key) as Row | undefined;
  if (had) {
    return { fresh: false, status: alphaStatus(had.seat, SEATS) };
  }
  // one network cannot fill the list by itself
  const fromIp = (d.prepare("SELECT COUNT(*) AS n FROM alpha_waitlist WHERE ip = ? AND created_at > ?").get(hashIp(extra.ip), now - 24 * 3600_000) as { n: number }).n;
  if (fromIp >= 5) throw new Error("Too many sign-ups from this network today.");
  d.prepare("INSERT INTO alpha_waitlist (key, email, created_at, token, handle, wallet, ref, ip, confirm_mail, seat_mail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'none', 'none')")
    .run(key, email, now, crypto.randomBytes(24).toString("base64url"), extra.handle || null, extra.wallet || null, extra.ref || null, hashIp(extra.ip));
  return { fresh: true, status: alphaStatus(null, SEATS) };
}

/**
 * Opening the link in an operator-approved invite mail: remembers the browser ONLY if already approved (seat != null).
 * Never self-approves or assigns a seat to an unapproved waitlist signup.
 */
export function alphaConfirm(token: string): { status: AlphaStatus; token: string } | null {
  const d = table();
  const row = d.prepare("SELECT * FROM alpha_waitlist WHERE token = ?").get(token) as Row | undefined;
  if (!row || row.seat == null) return null;
  return { status: alphaStatus(row.seat, SEATS), token: row.token };
}

/** Who the browser is, from the cookie set when an approved link was opened or an invite code was entered. */
export function alphaWho(cookie: string | null): AlphaStatus | null {
  const token = passToken(cookie);
  if (!token || !/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const row = table().prepare("SELECT seat FROM alpha_waitlist WHERE token = ?").get(token) as { seat: number | null } | undefined;
  return row ? alphaStatus(row.seat, SEATS) : null;
}
export const alphaCookie = (token: string, tester: boolean) => `et_alpha=${passValue(token, tester)}; Path=/; Max-Age=${180 * 86400}; SameSite=Lax; Secure; HttpOnly`;

function newCode(d: ReturnType<typeof table>): string {
  for (;;) {
    const c = makeCode(crypto.randomBytes(8));
    if (!d.prepare("SELECT 1 FROM alpha_waitlist WHERE code = ?").get(c)) return c;
  }
}

/** A code typed on /alpha: the tester it belongs to (their token), or null. */
export function alphaRedeem(input: unknown): { token: string; status: AlphaStatus } | null {
  const code = cleanCode(input);
  if (!code) return null;
  const row = table().prepare("SELECT token, seat FROM alpha_waitlist WHERE code = ?").get(code) as { token: string; seat: number | null } | undefined;
  if (!row || row.seat == null) return null;
  const status = alphaStatus(row.seat, SEATS);
  return status.state === "tester" ? { token: row.token, status } : null;
}

/** Operator listing of pending and approved waitlist sign-ups. */
export function alphaList() {
  const d = table();
  const pendingRows = d.prepare("SELECT email, created_at, handle, wallet FROM alpha_waitlist WHERE seat IS NULL ORDER BY created_at ASC, key ASC").all() as { email: string; created_at: number; handle: string | null; wallet: string | null }[];
  const approvedRows = d.prepare("SELECT seat, email, code, seat_mail, confirmed_at FROM alpha_waitlist WHERE seat IS NOT NULL ORDER BY seat ASC").all() as { seat: number; email: string; code: string | null; seat_mail: string; confirmed_at: number | null }[];
  const seated = approvedRows.length;
  return {
    seats: SEATS,
    approved: seated,
    pending: pendingRows.length,
    left: seatsLeft(seated, SEATS),
    gate: gateOn(),
    mailKey: !!KEY(),
    pendingRows: pendingRows.map((r) => ({ email: r.email, createdAt: new Date(r.created_at).toISOString(), handle: r.handle, wallet: r.wallet })),
    approvedRows: approvedRows.map((r) => ({ seat: r.seat, email: r.email, code: r.code ? showCode(r.code) : null, seatMail: r.seat_mail, approvedAt: r.confirmed_at ? new Date(r.confirmed_at).toISOString() : null })),
  };
}

export interface AlphaApproveOpts {
  emails?: string[];
  limit?: number;
  resend?: boolean;
  create?: boolean;
}

/**
 * Operator approval: explicitly approve specific email(s), the next N pending sign-ups, or all pending up to SEATS.
 * Generates unique invite codes and queues invite emails ONLY for explicitly approved entries.
 * `dry: true` previews without modifying the DB or sending any mail.
 */
export function alphaInvite(dry: boolean, opts: AlphaApproveOpts = {}) {
  const d = table();
  const totalJoined = (d.prepare("SELECT COUNT(*) AS n FROM alpha_waitlist").get() as { n: number }).n;
  let next = ((d.prepare("SELECT MAX(seat) AS m FROM alpha_waitlist").get() as { m: number | null }).m || 0) + 1;
  const alreadySeated = next - 1;

  const targetKeys: { key: string; email: string; create?: boolean }[] = [];
  const resendKeys: { key: string; email: string }[] = [];
  const notFound: string[] = [];
  const alreadyApproved: string[] = [];

  if (Array.isArray(opts.emails) && opts.emails.length > 0) {
    const seen = new Set<string>();
    for (const raw of opts.emails) {
      const cleaned = cleanEmail(raw);
      if (!cleaned) { notFound.push(String(raw)); continue; }
      const k = emailKey(cleaned);
      if (seen.has(k)) continue;
      seen.add(k);
      const row = d.prepare("SELECT key, email, seat, code FROM alpha_waitlist WHERE key = ?").get(k) as { key: string; email: string; seat: number | null; code: string | null } | undefined;
      if (!row) {
        if (opts.create) targetKeys.push({ key: k, email: cleaned, create: true });
        else notFound.push(cleaned);
      } else if (row.seat != null) {
        if (opts.resend && row.code) resendKeys.push({ key: row.key, email: row.email });
        else alreadyApproved.push(row.email);
      } else {
        targetKeys.push({ key: row.key, email: row.email });
      }
    }
  } else {
    const maxCount = typeof opts.limit === "number" && Number.isFinite(opts.limit) && opts.limit > 0
      ? Math.min(Math.floor(opts.limit), Math.max(0, SEATS - alreadySeated))
      : Math.max(0, SEATS - alreadySeated);
    if (maxCount > 0) {
      const rows = d.prepare("SELECT key, email FROM alpha_waitlist WHERE seat IS NULL ORDER BY created_at ASC, key ASC LIMIT ?").all(maxCount) as { key: string; email: string }[];
      for (const r of rows) targetKeys.push(r);
    }
  }

  const slotsAvailable = Math.max(0, SEATS - alreadySeated);
  const toApprove = targetKeys.slice(0, slotsAvailable);
  const overflow = targetKeys.slice(slotsAvailable).map((r) => r.email);

  const out = {
    joined: totalJoined,
    approved: toApprove.map((r) => r.email),
    invited: toApprove.length,
    resent: resendKeys.map((r) => r.email),
    alreadyApproved,
    notFound,
    overflow,
    alreadySeated,
    seatsLeftAfter: Math.max(0, slotsAvailable - toApprove.length),
    mailKey: !!KEY(),
    dry,
  };
  if (dry || (toApprove.length === 0 && resendKeys.length === 0)) return out;

  d.exec("BEGIN IMMEDIATE");
  try {
    const now = Date.now();
    const insertNew = d.prepare("INSERT INTO alpha_waitlist (key, email, created_at, token, confirmed_at, seat, code, confirm_mail, seat_mail, tries, next_try) VALUES (?, ?, ?, ?, ?, ?, ?, 'skip', 'queued', 0, 0)");
    const approveExisting = d.prepare("UPDATE alpha_waitlist SET seat = ?, confirmed_at = ?, code = ?, confirm_mail = 'skip', seat_mail = 'queued', tries = 0, next_try = 0 WHERE key = ? AND seat IS NULL");
    const requeueResend = d.prepare("UPDATE alpha_waitlist SET seat_mail = 'queued', tries = 0, next_try = 0 WHERE key = ? AND seat IS NOT NULL AND code IS NOT NULL");
    for (const r of toApprove) {
      const code = newCode(d);
      if (r.create) insertNew.run(r.key, r.email, now, crypto.randomBytes(24).toString("base64url"), now, next, code);
      else approveExisting.run(next, now, code, r.key);
      next++;
    }
    for (const r of resendKeys) {
      requeueResend.run(r.key);
    }
    d.prepare("INSERT INTO alpha_meta (k, v) VALUES ('invited', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(String(now));
    d.exec("COMMIT");
  } catch (e) { d.exec("ROLLBACK"); throw e; }
  kick();
  return out;
}

// ── mail ────────────────────────────────────────────────────────────────────────────────────────────────────
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
function frame(title: string, lines: string[], button?: { label: string; href: string }) {
  const text = [title, "", ...lines, ...(button ? ["", button.label + ": " + button.href] : []), "", "everytick — trade all of Solana", SITE].join("\n");
  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#0A0E1F">
<p style="font-size:15px;font-weight:700;letter-spacing:-.01em;margin:0 0 28px">everytick</p>
<h1 style="font-size:26px;line-height:1.15;letter-spacing:-.02em;margin:0 0 16px">${esc(title)}</h1>
${lines.map((l) => `<p style="font-size:15px;line-height:1.55;margin:0 0 12px;color:#3d3b35">${esc(l)}</p>`).join("\n")}
${button ? `<p style="margin:24px 0 8px"><a href="${esc(button.href)}" style="display:inline-block;background:#0A0E1F;color:#F4F5F7;text-decoration:none;font-weight:600;font-size:15px;padding:13px 22px;border-radius:10px">${esc(button.label)}</a></p>` : ""}
<p style="font-size:12px;line-height:1.5;color:#878DA0;margin:32px 0 0">You are getting this because your request at everytick.xyz was approved. If that was not you, ignore this email.</p></div>`;
  return { text, html };
}
function seatMail(row: Row) {
  const s = alphaStatus(row.seat, SEATS);
  if (s.state === "tester") return { subject: "Your everytick alpha code: " + (row.code ? showCode(row.code) : "#" + s.seat), ...frame("You are approved for everytick alpha (#" + s.seat + " of " + SEATS + ")", [
    ...(row.code ? ["Your invite code: " + showCode(row.code)] : []),
    "Click the button below to open the terminal and remember this browser. On another device, enter your code at " + SITE.replace(/^https?:\/\//, "") + "/alpha.",
    "This code is tied to your invite — please keep it private.",
    "Trade the way you normally do and reply to this email anytime with feedback.",
  ], { label: "Open the terminal", href: SITE + "/api/points/alpha/confirm?t=" + row.token + "&go=trade" }) };
  return { subject: "You are #" + s.queue + " on the waitlist", ...frame("You are #" + s.queue + " in line", [
    "The " + SEATS + " alpha seats went to earlier testers. You are number " + s.queue + " in line.",
    "When your seat is approved we will email your invite code.",
  ]) };
}
async function send(to: string, mail: { subject: string; text: string; html: string }): Promise<boolean> {
  const r = await fetch("https://api.resend.com/emails", { method: "POST", signal: AbortSignal.timeout(8000), headers: { authorization: "Bearer " + KEY(), "content-type": "application/json" }, body: JSON.stringify({ from: FROM, to: [to], subject: mail.subject, text: mail.text, html: mail.html }) });
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    console.error(`[alpha-mail] resend failed status=${r.status} to=${maskEmailDomain(to)} subject=${JSON.stringify(mail.subject)} body=${body.slice(0, 300)}`);
    return false;
  }
  return true;
}
let running = false, timer: NodeJS.Timeout | null = null;
/** Sends ONLY operator-approved seat_mail entries that are explicitly queued; retries up to 5 times on transient failure. */
async function drain() {
  if (running || !KEY()) return;
  running = true;
  try {
    const d = table(), now = Date.now();
    const rows = d.prepare("SELECT * FROM alpha_waitlist WHERE seat_mail = 'queued' AND seat IS NOT NULL AND next_try <= ? ORDER BY created_at LIMIT 10").all(now) as unknown as Row[];
    for (const row of rows) {
      let ok = false;
      try { ok = await send(row.email, seatMail(row)); } catch (err) {
        console.error(`[alpha-mail] send error (seat_mail) to=${maskEmailDomain(row.email)}:`, err instanceof Error ? err.message : String(err));
        ok = false;
      }
      if (ok) d.prepare("UPDATE alpha_waitlist SET seat_mail = 'sent', tries = 0, next_try = ? WHERE key = ?").run(Date.now(), row.key);
      else if (row.tries >= 4) d.prepare("UPDATE alpha_waitlist SET seat_mail = 'failed', next_try = ? WHERE key = ?").run(Date.now(), row.key);
      else d.prepare("UPDATE alpha_waitlist SET tries = tries + 1, next_try = ? WHERE key = ?").run(Date.now() + 30_000 * 2 ** row.tries, row.key);
    }
  } finally { running = false; }
}
function kick() {
  void drain().catch(() => undefined);
  timer ??= setInterval(() => void drain().catch(() => undefined), 20_000);
  timer.unref?.();
}
