/**
 * Closed alpha waitlist: storage, the confirmation link, and the two mails each person gets.
 *
 * Lives in the points database (one file on the primary host; the routes are under /api/points/, which the CDN
 * sends there for every method). An address is stored once, under the key that makes aliases one person. A seat
 * is taken when the link in the first mail is opened, in that order; the first ALPHA_SEATS are testers.
 *
 * Mail goes out through Resend's HTTP API when RESEND_API_KEY is set on the server. Without it nothing is lost:
 * sign-ups are kept and their mails stay queued until the key is there.
 */
import "server-only";
import crypto from "node:crypto";
import { db } from "./db";
import { ALPHA_SEATS, alphaStatus, cleanCode, emailKey, makeCode, maskEmailDomain, requeueColumn, seatsLeft, showCode, type AlphaStatus } from "@/features/points/model/alpha";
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
      confirm_mail TEXT NOT NULL DEFAULT 'queued', seat_mail TEXT NOT NULL DEFAULT 'none', tries INTEGER NOT NULL DEFAULT 0, next_try INTEGER NOT NULL DEFAULT 0
    ); CREATE INDEX IF NOT EXISTS alpha_seat ON alpha_waitlist(seat);
    CREATE TABLE IF NOT EXISTS alpha_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);`);
    // invite codes came later: a tester's code, unique
    const cols = (d.prepare("PRAGMA table_info(alpha_waitlist)").all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes("code")) d.exec("ALTER TABLE alpha_waitlist ADD COLUMN code TEXT; CREATE UNIQUE INDEX IF NOT EXISTS alpha_code ON alpha_waitlist(code);");
    ready = true;
  }
  return d;
}
interface Row { code?: string | null; key: string; email: string; created_at: number; token: string; confirmed_at: number | null; seat: number | null; handle: string | null; wallet: string | null; confirm_mail: string; seat_mail: string; tries: number; next_try: number }
const hashIp = (ip: string) => crypto.createHash("sha256").update("et-alpha:" + ip).digest("hex").slice(0, 16);

export function alphaCounts() {
  // the mail loop starts with the server, not with the next sign-up: addresses already queued (from before the mail
  // key was set) go out once the key is there, without waiting for someone new to join
  if (KEY() && !timer) kick();
  const r = table().prepare("SELECT COUNT(*) AS joined, COUNT(seat) AS confirmed FROM alpha_waitlist").get() as { joined: number; confirmed: number };
  return { seats: SEATS, confirmed: r.confirmed, left: seatsLeft(r.confirmed, SEATS), joined: r.joined, gate: GATE, mail: !!KEY() };
}
/**
 * For the ops checks: mail waiting to go out, and mail given up on in the last day. A mail given up on is marked
 * with the time it was (next_try); one bounced address weeks ago is history, not something to look at now, and
 * counted for ever it kept the check at "warn" for good (cdn-check@example.com, 16 Nov 2026).
 */
export function alphaMailState() {
  const r = table().prepare("SELECT SUM(CASE WHEN confirm_mail = 'queued' OR seat_mail = 'queued' THEN 1 ELSE 0 END) AS queued, SUM(CASE WHEN (confirm_mail = 'failed' OR seat_mail = 'failed') AND next_try > ? THEN 1 ELSE 0 END) AS failed FROM alpha_waitlist").get(Date.now() - 86_400_000) as { queued: number | null; failed: number | null };
  return { gate: GATE, mailKey: !!KEY(), queued: r.queued || 0, failed: r.failed || 0 };
}
/** Signs an address up, or finds it again. The same answer either way: whoever types an address learns nothing about it. */
export function alphaJoin(email: string, extra: { handle?: string | null; wallet?: string | null; ref?: string | null; ip: string }): { fresh: boolean; status: AlphaStatus } {
  const d = table(), key = emailKey(email), now = Date.now();
  const had = d.prepare("SELECT * FROM alpha_waitlist WHERE key = ?").get(key) as Row | undefined;
  if (had) {
    // asked again: re-queue confirm_mail if unconfirmed, or seat_mail (invite code / login link) if already seated (10 min cooldown)
    const col = requeueColumn(had, now);
    if (col) d.prepare(`UPDATE alpha_waitlist SET ${col} = 'queued', tries = 0, next_try = ? WHERE key = ?`).run(now, key);
    kick();
    return { fresh: false, status: alphaStatus(had.seat, SEATS) };
  }
  // one network cannot fill the list by itself
  const fromIp = (d.prepare("SELECT COUNT(*) AS n FROM alpha_waitlist WHERE ip = ? AND created_at > ?").get(hashIp(extra.ip), now - 24 * 3600_000) as { n: number }).n;
  if (fromIp >= 5) throw new Error("Too many sign-ups from this network today.");
  d.prepare("INSERT INTO alpha_waitlist (key, email, created_at, token, handle, wallet, ref, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(key, email, now, crypto.randomBytes(24).toString("base64url"), extra.handle || null, extra.wallet || null, extra.ref || null, hashIp(extra.ip));
  kick();
  return { fresh: true, status: alphaStatus(null, SEATS) };
}
/** Opening the link in the mail: takes the next seat (once) and answers where that leaves the person. */
export function alphaConfirm(token: string): { status: AlphaStatus; token: string } | null {
  const d = table();
  const row = d.prepare("SELECT * FROM alpha_waitlist WHERE token = ?").get(token) as Row | undefined;
  if (!row) return null;
  if (row.seat == null) {
    d.exec("BEGIN IMMEDIATE");
    try {
      const next = ((d.prepare("SELECT MAX(seat) AS m FROM alpha_waitlist").get() as { m: number | null }).m || 0) + 1;
      d.prepare("UPDATE alpha_waitlist SET seat = ?, confirmed_at = ?, code = ?, seat_mail = 'queued', tries = 0, next_try = 0 WHERE token = ? AND seat IS NULL").run(next, Date.now(), next <= SEATS ? newCode(d) : null, token);
      d.exec("COMMIT");
      row.seat = next;
    } catch (e) { d.exec("ROLLBACK"); throw e; }
    kick();
  }
  return { status: alphaStatus(row.seat, SEATS), token: row.token };
}
/** Who the browser is, from the cookie set when the link was opened or a code was entered. */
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
const meta = (k: string) => (table().prepare("SELECT v FROM alpha_meta WHERE k = ?").get(k) as { v: string } | undefined)?.v ?? null;

/** A code typed on /alpha: the tester it belongs to (their token), or null. */
export function alphaRedeem(input: unknown): { token: string; status: AlphaStatus } | null {
  const code = cleanCode(input);
  if (!code) return null;
  const row = table().prepare("SELECT token, seat FROM alpha_waitlist WHERE code = ?").get(code) as { token: string; seat: number | null } | undefined;
  if (!row || row.seat == null) return null;
  const status = alphaStatus(row.seat, SEATS);
  return status.state === "tester" ? { token: row.token, status } : null;
}

/**
 * The invites: everyone on the list who has no seat yet gets one, in the order they signed up. The first SEATS are
 * testers and get a code and a link; the rest get their place in line. The mail that asked people to confirm is not
 * sent to them any more. `dry`: only count. Run once by the operator (POST /api/points/alpha/invite).
 */
export function alphaInvite(dry: boolean) {
  const d = table();
  const rows = d.prepare("SELECT key FROM alpha_waitlist WHERE seat IS NULL ORDER BY created_at, key").all() as { key: string }[];
  let next = ((d.prepare("SELECT MAX(seat) AS m FROM alpha_waitlist").get() as { m: number | null }).m || 0) + 1;
  const testers = Math.max(0, Math.min(rows.length, SEATS - next + 1));
  const out = { joined: (d.prepare("SELECT COUNT(*) AS n FROM alpha_waitlist").get() as { n: number }).n, invited: testers, inLine: rows.length - testers, alreadySeated: next - 1, mail: !!KEY(), dry };
  if (dry) return out;
  d.exec("BEGIN IMMEDIATE");
  try {
    const now = Date.now();
    const set = d.prepare("UPDATE alpha_waitlist SET seat = ?, confirmed_at = ?, code = ?, confirm_mail = 'skip', seat_mail = 'queued', tries = 0, next_try = 0 WHERE key = ? AND seat IS NULL");
    for (const r of rows) { set.run(next, now, next <= SEATS ? newCode(d) : null, r.key); next++; }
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
<p style="font-size:12px;line-height:1.5;color:#878DA0;margin:32px 0 0">You are getting this because this address was entered at everytick.xyz. If that was not you, ignore it and nothing happens.</p></div>`;
  return { text, html };
}
function confirmMail(row: Row) {
  const left = alphaCounts().left;
  return { subject: "Confirm your seat request", ...frame("One click to hold your place", [
    "The closed alpha has " + SEATS + " seats and they go to the first people who confirm." + (left > 0 ? " " + left + " are open right now." : " They are taken; confirming puts you next in line."),
    "Your place is not held until you open this link.",
  ], { label: "Confirm my email", href: SITE + "/api/points/alpha/confirm?t=" + row.token }) };
}
function seatMail(row: Row) {
  const s = alphaStatus(row.seat, SEATS);
  if (s.state === "tester") return { subject: "Your everytick alpha code: " + (row.code ? showCode(row.code) : "#" + s.seat), ...frame("You are alpha tester #" + s.seat + " of " + SEATS, [
    ...(row.code ? ["Your code: " + showCode(row.code)] : []),
    "The button opens the terminal and remembers this browser. On your phone or another computer, enter the code at " + SITE.replace(/^https?:\/\//, "") + "/alpha.",
    "The code is yours: it is tied to this invite, so please keep it to yourself.",
    "What we would like from you: trade the way you normally do, and tell us where it was slow, wrong or confusing. Reply to this mail, it reaches the team.",
  ], { label: "Open the terminal", href: SITE + "/api/points/alpha/confirm?t=" + row.token + "&go=trade" }) };
  return { subject: "You are #" + s.queue + " on the waitlist", ...frame("You are #" + s.queue + " in line", [
    "The " + SEATS + " alpha seats went to the people who were on the list before you. You are number " + s.queue + " behind them, and that order holds.",
    "When a seat opens we mail the next person in line. There is nothing else to do.",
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
/** Sends what is queued, a few at a time; a failure is tried again later, five times in all. */
async function drain() {
  if (running || !KEY()) return;
  running = true;
  try {
    const d = table(), now = Date.now();
    // until the operator sends the invites, the old "confirm your email" mail waits: the invite replaces it
    const confirmOk = meta("invited") ? "confirm_mail = 'queued' OR " : "";
    const rows = d.prepare(`SELECT * FROM alpha_waitlist WHERE (${confirmOk}seat_mail = 'queued') AND next_try <= ? ORDER BY created_at LIMIT 10`).all(now) as unknown as Row[];
    for (const row of rows) {
      const which = row.seat_mail === "queued" ? "seat_mail" : "confirm_mail";
      let ok = false;
      try { ok = await send(row.email, which === "seat_mail" ? seatMail(row) : confirmMail(row)); } catch (err) {
        console.error(`[alpha-mail] send error (${which}) to=${maskEmailDomain(row.email)}:`, err instanceof Error ? err.message : String(err));
        ok = false;
      }
      if (ok) d.prepare(`UPDATE alpha_waitlist SET ${which} = 'sent', tries = 0, next_try = ? WHERE key = ?`).run(Date.now(), row.key);
      else if (row.tries >= 4) d.prepare(`UPDATE alpha_waitlist SET ${which} = 'failed', next_try = ? WHERE key = ?`).run(Date.now(), row.key);
      else d.prepare("UPDATE alpha_waitlist SET tries = tries + 1, next_try = ? WHERE key = ?").run(Date.now() + 30_000 * 2 ** row.tries, row.key);
    }
  } finally { running = false; }
}
function kick() {
  void drain().catch(() => undefined);
  timer ??= setInterval(() => void drain().catch(() => undefined), 20_000);
  timer.unref?.();
}
