/**
 * What Ask adds for a tokenized stock (owner, 3 Dec 2026: "1–3 first"): is the US share market open now, how far the
 * token sits from the share's own price, the US data releases around the chart, and how the issuer's token works
 * (dividends, splits, who may redeem). All written as lines for the DATA block (facts.ts).
 * Shared by server and browser; nothing here reaches the network.
 */
import { easternToUnix } from "../../asset/model/releases.ts";

// ---- the US share market's day: regular 9:30–16:00 New York time, pre-market from 4:00, after-hours to 20:00 ----

const NY = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
function nyParts(ms: number) {
  const p = Object.fromEntries(NY.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, wd: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) };
}
const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const dow = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
/** the n-th weekday `wd` of a month (n = -1: the last) */
function nth(y: number, m: number, wd: number, n: number): number {
  if (n > 0) { const first = dow(y, m, 1); return 1 + ((wd - first + 7) % 7) + (n - 1) * 7; }
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return last - ((dow(y, m, last) - wd + 7) % 7);
}
/** a fixed-date holiday moved off a weekend: Saturday → Friday, Sunday → Monday */
function observed(y: number, m: number, d: number): string {
  const w = dow(y, m, d);
  const t = Date.UTC(y, m - 1, d) + (w === 6 ? -1 : w === 0 ? 1 : 0) * 86_400_000;
  const o = new Date(t);
  return ymd(o.getUTCFullYear(), o.getUTCMonth() + 1, o.getUTCDate());
}
/** Easter Sunday (Gregorian, anonymous algorithm) */
function easter(y: number): [number, number] {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return [month, day];
}
/**
 * The NYSE's full-day holidays by its rules, and its usual 13:00 early closes (the day after Thanksgiving, Christmas
 * Eve). A New Year's Day on a Saturday is not moved to the Friday before (the NYSE rule). Other one-off closures and
 * early closes are not known here.
 */
export function marketDays(y: number): { holidays: Map<string, string>; early: Set<string> } {
  const H = new Map<string, string>();
  const ny = dow(y, 1, 1);
  if (ny !== 6) H.set(ny === 0 ? ymd(y, 1, 2) : ymd(y, 1, 1), "New Year's Day");
  H.set(ymd(y, 1, nth(y, 1, 1, 3)), "Martin Luther King Jr. Day");
  H.set(ymd(y, 2, nth(y, 2, 1, 3)), "Presidents' Day");
  const [em, ed] = easter(y);
  const gf = new Date(Date.UTC(y, em - 1, ed) - 2 * 86_400_000);
  H.set(ymd(y, gf.getUTCMonth() + 1, gf.getUTCDate()), "Good Friday");
  H.set(ymd(y, 5, nth(y, 5, 1, -1)), "Memorial Day");
  H.set(observed(y, 6, 19), "Juneteenth");
  H.set(observed(y, 7, 4), "Independence Day");
  H.set(ymd(y, 9, nth(y, 9, 1, 1)), "Labor Day");
  const thanks = nth(y, 11, 4, 4);
  H.set(ymd(y, 11, thanks), "Thanksgiving");
  H.set(observed(y, 12, 25), "Christmas");
  const early = new Set<string>([ymd(y, 11, thanks + 1)]);
  const xmasEve = dow(y, 12, 24);
  if (xmasEve >= 1 && xmasEve <= 5 && !H.has(ymd(y, 12, 24))) early.add(ymd(y, 12, 24));
  return { holidays: H, early };
}

export type SessionState = "regular" | "pre-market" | "after-hours" | "closed";
export interface Session { state: SessionState; why: string | null; nextOpen: number; /** today's regular close, while the regular session is on (unix seconds) */ closesAt: number | null }

/** where the US share market is at `ms`, and when its next regular session opens (unix seconds) */
export function usSession(ms: number): Session {
  const p = nyParts(ms);
  const key = ymd(p.y, p.m, p.d);
  const { holidays, early } = marketDays(p.y);
  const mins = p.h * 60 + p.mi;
  const weekday = p.wd >= 1 && p.wd <= 5;
  const holiday = holidays.get(key) || null;
  const close = early.has(key) ? 13 * 60 : 16 * 60;
  let state: SessionState = "closed", why: string | null = null;
  if (!weekday) why = "weekend";
  else if (holiday) why = holiday;
  else if (mins >= 9 * 60 + 30 && mins < close) state = "regular";
  else if (mins >= 4 * 60 && mins < 9 * 60 + 30) state = "pre-market";
  else if (mins >= close && mins < 20 * 60) { state = "after-hours"; if (close < 16 * 60) why = "early close at 13:00"; }
  // the next regular open: today's if it is still ahead, else the next trading day's
  let nextOpen = 0;
  for (let i = 0; i < 12 && !nextOpen; i++) {
    const day = new Date(Date.UTC(p.y, p.m - 1, p.d) + i * 86_400_000);
    const y = day.getUTCFullYear(), m = day.getUTCMonth() + 1, d = day.getUTCDate(), w = day.getUTCDay();
    if (w === 0 || w === 6 || marketDays(y).holidays.has(ymd(y, m, d))) continue;
    const t = easternToUnix(y, m, d, 9, 30);
    if (t * 1000 > ms) nextOpen = t;
  }
  const closesAt = state === "regular" ? easternToUnix(p.y, p.m, p.d, Math.floor(close / 60), close % 60) : null;
  return { state, why, nextOpen, closesAt };
}

// ---- the token against the share ----------------------------------------------------------------------------

/** the token's price against the share's latest price: percent above (+) or below (−) */
export const gapPct = (token: number, share: number) => ((token - share) / share) * 100;

// ---- how each issuer's token works (sources in the Claude Docs "Everytick AI 답변 기준") ------------------------

/** what the issuers publish about their tokens; kept short and to what their pages say */
export const ISSUER_NOTES: Record<string, string[]> = {
  xStocks: [
    "xStocks are issued by Backed Assets (Jersey). Each token tracks one share of the named company or fund, backed by shares the issuer holds.",
    "Dividends are not paid in cash: they are reinvested, and holders' displayed balances rise through the token's multiplier. Splits and reverse splits also change the multiplier.",
    "Holding the token gives no shareholder rights such as voting. It is not offered to US persons.",
  ],
  Ondo: [
    "Ondo Global Markets tokens track the total return of the named US stock or ETF: dividends are reinvested (after withholding tax) rather than paid out, and corporate actions are reflected in the token.",
    "Eligible investors mint and redeem with Ondo; everyone else buys and sells on markets such as this one. It is not offered to US persons.",
  ],
};

const num = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

export interface StockFacts {
  issuer: string | null; ticker: string | null; company: string | null;
  multiplier: number | null; paused: boolean | null;
  /** the token's pool liquidity in dollars (a token with almost none has a stale price) */
  liquidity?: number | null;
  /** a multiplier change the issuer has scheduled (a split announced ahead): the new value and when (unix seconds) */
  nextMultiplier?: { value: number; at: number } | null;
  tokenPrice: number | null;
  /** the share's latest price from Everytick's equity reference, and the time of that price (unix seconds) */
  share: { price: number; at: number } | null;
}

/** the DATA lines for a tokenized stock; `when` writes a time in the question's zone */
export function stockLines(f: StockFacts, s: Session, when: (t: number) => string, nowMs: number): string[] {
  const L: string[] = [];
  const state = s.state === "regular" ? "open (regular session)" : s.state === "closed" ? "closed" + (s.why ? " (" + s.why + ")" : "") : s.state + (s.why ? " (" + s.why + ")" : "");
  L.push("US share market now: " + state + (s.closesAt ? ", closes " + when(s.closesAt) : ". Next regular open: " + when(s.nextOpen)) + ". The token trades around the clock; while the market is closed it can move away from the share.");
  if (f.share && f.tokenPrice && f.liquidity != null && f.liquidity < 1000) {
    L.push("Share " + (f.ticker || "") + " latest price " + num(f.share.price) + " at " + when(f.share.at) + ". The token has almost no pool liquidity, so its quoted price may be stale; no gap is given.");
  } else if (f.share && f.tokenPrice) {
    const age = Math.round((nowMs / 1000 - f.share.at) / 60);
    const g = gapPct(f.tokenPrice, f.share.price);
    L.push("Share " + (f.ticker || "") + " latest price " + num(f.share.price) + " at " + when(f.share.at) + (age > 90 ? " (" + Math.round(age / 60) + "h ago)" : "")
      + " (Everytick's equity reference, includes extended hours); the token is " + (g >= 0 ? "+" : "") + g.toFixed(2) + "% from it.");
  } else L.push("Share's own latest price: not available.");
  if (f.multiplier != null) L.push("Token multiplier on chain: " + f.multiplier.toFixed(6) + (f.multiplier > 1.0000001 ? " (raised by reinvested dividends or splits; wallets show balances scaled by it, and the quoted price is per displayed token)" : "") + ".");
  if (f.nextMultiplier && f.nextMultiplier.at * 1000 > nowMs) L.push("Scheduled on chain: the multiplier changes to " + f.nextMultiplier.value.toFixed(6) + " at " + when(f.nextMultiplier.at) + " (a dividend reinvestment, split or similar corporate action).");
  if (f.paused) L.push("The issuer has PAUSED this token on chain: transfers and trades may fail.");
  for (const n of (f.issuer && ISSUER_NOTES[f.issuer]) || []) L.push("Issuer: " + n);
  return L;
}

// ---- US data releases (the site's Releases view: BLS, BEA, the Fed) ------------------------------------------

export interface ReleaseIndicator { name: string; full: string; tier: number; label: string | null; unit: string | null; digits: number; next: number | null; past: { time: number; value: number | null; previous: number | null }[] }

/** the releases ahead in the next `days`, and those inside the chart period, as DATA lines */
export function releaseLines(ind: ReleaseIndicator[], nowMs: number, from: number | null, when: (t: number) => string, days = 14, to: number | null = null): string[] {
  const now = nowMs / 1000, until = to == null ? now : Math.min(to, now);
  const ahead = ind.filter((i) => i.next && i.next > now && i.next < now + days * 86_400).sort((a, b) => a.next! - b.next!).slice(0, 6);
  const fmt = (v: number | null, i: ReleaseIndicator) => (v == null ? "n/a" : v.toFixed(i.digits) + (i.unit ? " " + i.unit : ""));
  const during = from == null ? [] : ind.flatMap((i) => i.past.filter((p) => p.time >= from && p.time <= until).map((p) => ({ i, p })))
    .sort((a, b) => b.p.time - a.p.time).slice(0, 6);
  const L: string[] = [];
  L.push("US data releases in the next " + days + " days: " + (ahead.length ? ahead.map((i) => i.name + " (" + i.full + ") " + when(i.next!)).join("; ") : "none scheduled") + ".");
  if (during.length) L.push("Released during the chart period: " + during.map(({ i, p }) => i.name + " " + when(p.time) + " " + fmt(p.value, i) + " (previous " + fmt(p.previous, i) + ")").join("; ") + ".");
  return L;
}
