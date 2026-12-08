/**
 * What a wallet has made trading through everytick, today and since its first trade (owner, 1 Dec 2026: "show
 * cumulative and today's return at a glance, like Binance; only trades made through everytick count; today starts at
 * 00:00 UTC, as on Binance").
 *
 * Step one (this file): perps on Phoenix, and the positions open now on GMX-Solana and Jupiter Perps. Swaps, and
 * positions on those two venues once closed, come next.
 *
 * Phoenix. Its API lists every fill of the trader account with the profit it realised and the fee it paid, and every
 * funding payment; a fill is an everytick trade when its transaction went out through our send path (the house's
 * routed record). Positions are kept by Phoenix in "virtual quote" terms: a market's position is worth
 * `base * mark + virtualQuote` beyond the collateral, and realising profit moves it from the virtual quote into the
 * collateral. So:
 *   all-time = realised profit less fees of everytick fills + funding since the first one + the open positions'
 *              unrealised profit in the markets traded through everytick
 *   today    = the same, realised and funding since 00:00 UTC, + the change of those positions' unrealised profit
 *              since 00:00 (their size and virtual quote at 00:00 read from the first fill after it, or, with no fill
 *              since, the size held now moved by the mark since 00:00)
 * Venues, step one: the open positions' unrealised profit (all-time), and its change since 00:00 (all of it for a
 * position opened today).
 *
 * The return is the profit over the money at work: Phoenix's largest net deposit at any time and the collateral
 * in the open venue positions (all-time); the account's worth at 00:00 and what was added since (today).
 */

export interface PhxFill { sig: string; t: number; symbol: string; baseBefore: number; vqBefore: number; realized: number; fee: number }
export interface PhxFunding { t: number; symbol: string; usd: number }
export interface PhxTransfer { t: number; usd: number /* positive deposit, negative withdrawal */ }
/** a Phoenix position now: its size in base units (negative short), mark and unrealised profit */
export interface PhxNow { symbol: string; base: number; mark: number | null; pnl: number | null }
/** a position open now on another venue */
export interface VenueNow { id: string; venue: string; symbol: string; side: "long" | "short"; sizeUsd: number; collateralUsd: number | null; entry: number | null; pnlUsd: number | null; openedAt?: number | null }

export interface EtPnlInput {
  now: number;
  /** 00:00 UTC of today, in ms */
  dayStart: number;
  /** the wallet's Phoenix transactions sent through everytick */
  routed: ReadonlySet<string>;
  fills: PhxFill[]; funding: PhxFunding[]; transfers: PhxTransfer[];
  phoenix: PhxNow[];
  /** the Phoenix account's worth now (collateral + unrealised), for today's base */
  phoenixEquity: number | null;
  venues: VenueNow[];
  /** a market's mark at 00:00 UTC */
  markAtDayStart: (symbol: string) => number | null;
}
export interface EtPart { today: number; all: number; realized: number; fees: number; funding: number; unrealized: number }
export interface EtPnl {
  today: number; all: number; todayPct: number | null; allPct: number | null;
  /** the first everytick trade counted */
  since: number | null;
  phoenix: EtPart; venues: { today: number; all: number; positions: number };
  /** what the percentages are of */
  capital: number | null; dayBase: number | null;
}

const UTC_DAY = 86_400_000;
/** 00:00 UTC of the day `ms` falls on */
export const utcDayStart = (ms: number) => Math.floor(ms / UTC_DAY) * UTC_DAY;

/* eslint-disable @typescript-eslint/no-explicit-any */
const rows = (v: any): any[] => (Array.isArray(v) ? v : Array.isArray(v?.data) ? v.data : Array.isArray(v?.events) ? v.events : []);
const num = (v: unknown): number => { const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN; return Number.isFinite(n) ? n : 0; };
const when = (v: unknown): number => { const t = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(String(v || "")); return Number.isFinite(t) ? t : 0; };

/** Phoenix's trades-history page: base and virtual quote in base units and dollars, profit and fee in dollars */
export function readPhxFills(payload: unknown): PhxFill[] {
  return rows(payload).map((r) => ({ sig: String(r.signature || ""), t: when(r.timestamp), symbol: String(r.marketSymbol || r.symbol || ""), baseBefore: num(r.baseLotsBefore), vqBefore: num(r.virtualQuoteLotsBefore), realized: num(r.realizedPnl), fee: num(r.fees) }))
    .filter((f) => f.sig && f.t > 0 && f.symbol);
}
/** Phoenix's funding-history page: a payment in dollars, negative when paid */
export function readPhxFunding(payload: unknown): PhxFunding[] {
  return rows(payload).map((r) => ({ t: when(r.timestamp), symbol: String(r.symbol || r.marketSymbol || ""), usd: num(r.fundingPayment ?? r.amount) })).filter((f) => f.t > 0 && f.symbol);
}
/** Phoenix's collateral-history page: deposits and withdrawals, amounts in millionths of a dollar */
export function readPhxTransfers(payload: unknown): PhxTransfer[] {
  return rows(payload).map((r) => ({ t: when(r.timestamp), usd: (/withdraw/i.test(String(r.eventType || "")) ? -1 : /deposit/i.test(String(r.eventType || "")) ? 1 : 0) * num(r.amount) / 1e6 }))
    .filter((x) => x.t > 0 && x.usd !== 0);
}

/**
 * A market's price at 00:00 UTC from its hourly candles (time in seconds): the open of the hour that starts then, or
 * the close of the last hour before it. The five-minute market record this was read from stopped with the remodel
 * (2 Dec 2026: its writer runs only with ET_ENABLE_LEGACY_PERPS=1); the chart's candles go on.
 */
export function markAtFromBars(bars: { time: number; open: number; close: number }[], dayStart: number): number | null {
  const at = dayStart / 1000;
  const hour = bars.find((b) => b.time === at && b.open > 0);
  if (hour) return hour.open;
  const before = bars.filter((b) => b.time < at && b.close > 0).sort((a, b) => b.time - a.time)[0];
  return before?.close ?? null;
}

export function everytickPnl(i: EtPnlInput): EtPnl {
  // Phoenix
  const ours = i.fills.filter((f) => i.routed.has(f.sig));
  const since = ours.length ? Math.min(...ours.map((f) => f.t)) : null;
  const markets = new Set(ours.map((f) => f.symbol));
  const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
  const realized = sum(ours.map((f) => f.realized)), fees = sum(ours.map((f) => f.fee));
  const realizedToday = sum(ours.filter((f) => f.t >= i.dayStart).map((f) => f.realized - f.fee));
  const funded = since == null ? [] : i.funding.filter((f) => f.t >= since && markets.has(f.symbol));
  const funding = sum(funded.map((f) => f.usd)), fundingToday = sum(funded.filter((f) => f.t >= i.dayStart).map((f) => f.usd));
  let unrealized = 0, moved = 0;
  for (const m of markets) {
    const now = i.phoenix.find((p) => p.symbol === m);
    const pnlNow = now?.pnl ?? 0;
    unrealized += pnlNow;
    const mark0 = i.markAtDayStart(m);
    // every fill in the market since 00:00, ours or not, changed the position whose worth is compared
    const first = i.fills.filter((f) => f.symbol === m && f.t >= i.dayStart).sort((a, b) => a.t - b.t)[0];
    if (first) { if (mark0 != null) moved += pnlNow - (first.baseBefore * mark0 + first.vqBefore); }
    else if (now && now.mark != null && mark0 != null) moved += now.base * (now.mark - mark0);
  }
  const phoenix: EtPart = { realized, fees, funding, unrealized, all: realized - fees + funding + unrealized, today: realizedToday + fundingToday + moved };

  // the other venues' open positions
  let venueAll = 0, venueToday = 0, venueAt0 = 0, venueAdded = 0;
  for (const v of i.venues) {
    const pnl = v.pnlUsd ?? 0;
    venueAll += pnl;
    const openedToday = v.openedAt != null && v.openedAt >= i.dayStart;
    const mark0 = i.markAtDayStart(v.symbol);
    const pnl0 = openedToday || !v.entry || mark0 == null ? (openedToday ? 0 : null) : (v.side === "long" ? 1 : -1) * v.sizeUsd * (mark0 / v.entry - 1);
    if (pnl0 != null) venueToday += pnl - pnl0;
    if (openedToday) venueAdded += v.collateralUsd ?? 0; else venueAt0 += (v.collateralUsd ?? 0) + (pnl0 ?? pnl);
  }

  // the money at work: Phoenix's largest net deposit at any time (when traded through everytick), the venues' collateral
  let net = 0, peak = 0;
  for (const x of [...i.transfers].sort((a, b) => a.t - b.t)) { net += x.usd; peak = Math.max(peak, net); }
  const venueCollateral = sum(i.venues.map((v) => v.collateralUsd ?? 0));
  const capital = (since != null ? peak : 0) + venueCollateral;
  // today's base: what the account was worth at 00:00 and what was put in since
  const inToday = sum(i.transfers.filter((x) => x.t >= i.dayStart && x.usd > 0).map((x) => x.usd));
  const netToday = sum(i.transfers.filter((x) => x.t >= i.dayStart).map((x) => x.usd));
  const phxAt0 = since != null && i.phoenixEquity != null ? i.phoenixEquity - phoenix.today - netToday : 0;
  const dayBase = phxAt0 + venueAt0 + inToday + venueAdded;

  const all = phoenix.all + venueAll, today = phoenix.today + venueToday;
  return {
    today, all, since,
    todayPct: dayBase > 0 ? today / dayBase : null,
    allPct: capital > 0 ? all / capital : null,
    phoenix, venues: { today: venueToday, all: venueAll, positions: i.venues.length },
    capital: capital > 0 ? capital : null, dayBase: dayBase > 0 ? dayBase : null,
  };
}
