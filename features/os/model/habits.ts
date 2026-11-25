/**
 * The terminal learns from how its trader uses it, and proposes a change to itself.
 *
 * What is kept: counts, a day at a time, of the markets the trader put on a board, the blocks they went to open,
 * the bar lengths they chose, and how many orders and swaps they sent (not their size, price or result). It stays on this device (nothing is sent anywhere) and fourteen days of it are
 * kept. What comes out is a proposal in the same form Ask makes (features/os/model/ask.ts): exact, said in words
 * with its reason, and nothing changes until the trader accepts. These are rules, not a language model: a change
 * to the terminal has to be the same every time and explainable from the counts shown.
 *
 * Proposals, the first that applies:
 *  1. a block the trader opened from elsewhere on three or more days' worth of occasions (5+) that this board
 *     does not hold                                             → add it to this board
 *  2. a market the trader keeps putting on a board (6+ times) that none of this board's groups is on
 *                                                               → put it in the group used least
 *  3. the trader keeps changing the chart to one bar length (6+ times) and the board's chart opens on another
 *                                                               → open the chart on that length
 * From trading (an order or a swap the trader's wallet signed and that was sent), ahead of those:
 *  · two or more orders and no Positions block              → add Positions
 *  · three or more orders at 10x or more and no Liquidation map → add it
 *  · three or more swaps and no Swap or Token block         → add Swap
 *  and an order counts three times toward its market in rule 2.
 * A proposal turned down is not made again for a week.
 */
import type { WidgetKind } from "../../workspace/model.ts";

export type Group = "a" | "b" | "c" | "d";
export interface Day { markets: Record<string, number>; blocks: Record<string, number>; bars: Record<string, number>; /** what the trader did with money: "open" (an order that opens or adds), "lev10" (one at 10x or more), "nostop" (one with no stop), "swap" */ acts?: Record<string, number> }
export interface Habits { v: 1; days: Record<string, Day>; no: Record<string, number> }
export type HabitEvent = { kind: "market"; symbol: string } | { kind: "block"; block: WidgetKind } | { kind: "bar"; sec: number }
  /** an order the trader's wallet signed and that was sent: the market, its leverage if known, whether it carried a stop */
  | { kind: "order"; symbol: string; leverage?: number | null; stop?: boolean }
  | { kind: "swap" };

export type Suggestion =
  | { key: string; do: "add"; block: WidgetKind; times: number; /** what it comes from when not from opening the block itself */ from?: "orders" | "leverage" | "swaps" }
  | { key: string; do: "group"; group: Group; symbol: string; was: string; times: number }
  | { key: string; do: "bar"; sec: number; times: number };

export const KEEP_DAYS = 14, QUIET_DAYS = 7;
export const MIN_BLOCK = 5, MIN_MARKET = 6, MIN_BAR = 6;
/** from trading: orders before Positions is proposed, orders at 10x or more before the Liquidation map, swaps before Swap; an order counts this much toward its market */
export const MIN_ORDERS = 2, MIN_LEV = 3, MIN_SWAPS = 3, ORDER_WEIGHT = 3;
const DAY_MS = 86_400_000;

export const empty = (): Habits => ({ v: 1, days: {}, no: {} });
export const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);

/** What was stored, made safe: anything malformed is dropped. */
export function readHabits(raw: string | null | undefined): Habits {
  let j: unknown;
  try { j = JSON.parse(raw || "null"); } catch { return empty(); }
  if (!j || typeof j !== "object" || (j as Habits).v !== 1) return empty();
  const out = empty();
  const counts = (o: unknown): Record<string, number> => {
    const r: Record<string, number> = {};
    if (o && typeof o === "object") for (const [k, n] of Object.entries(o as Record<string, unknown>)) if (typeof n === "number" && n > 0 && Number.isFinite(n) && k.length <= 24) r[k] = Math.floor(n);
    return r;
  };
  const days = (j as Habits).days;
  if (days && typeof days === "object") for (const [d, v] of Object.entries(days)) if (/^\d{4}-\d{2}-\d{2}$/.test(d) && v && typeof v === "object") { out.days[d] = { markets: counts(v.markets), blocks: counts(v.blocks), bars: counts(v.bars) }; const acts = counts(v.acts); if (Object.keys(acts).length) out.days[d].acts = acts; }
  out.no = counts((j as Habits).no);
  return out;
}

/** The record after one thing the trader did. Days older than the window are dropped here. */
export function note(h: Habits, e: HabitEvent, now: number): Habits {
  const today = dayOf(now), oldest = dayOf(now - (KEEP_DAYS - 1) * DAY_MS);
  const days: Habits["days"] = {};
  for (const [d, v] of Object.entries(h.days)) if (d >= oldest && d <= today) days[d] = v;
  const cur = days[today] || { markets: {}, blocks: {}, bars: {} };
  const bump = (o: Record<string, number>, k: string) => ({ ...o, [k]: (o[k] || 0) + 1 });
  if (e.kind === "market") days[today] = { ...cur, markets: bump(cur.markets, e.symbol) };
  else if (e.kind === "block") days[today] = { ...cur, blocks: bump(cur.blocks, e.block) };
  else if (e.kind === "bar") days[today] = { ...cur, bars: bump(cur.bars, String(e.sec)) };
  else if (e.kind === "swap") days[today] = { ...cur, acts: bump(cur.acts || {}, "swap") };
  else {
    // an order: trading a market says more about it than looking at it
    let acts = bump(cur.acts || {}, "open");
    if ((e.leverage || 0) >= 10) acts = bump(acts, "lev10");
    if (!e.stop) acts = bump(acts, "nostop");
    days[today] = { ...cur, acts, markets: { ...cur.markets, [e.symbol]: (cur.markets[e.symbol] || 0) + ORDER_WEIGHT } };
  }
  const no: Habits["no"] = {};
  for (const [k, t] of Object.entries(h.no)) if (now - t < QUIET_DAYS * DAY_MS) no[k] = t;
  return { v: 1, days, no };
}

/** The trader turned a proposal down: it is not made again for a week. */
export function decline(h: Habits, key: string, now: number): Habits {
  return { ...h, no: { ...h.no, [key]: now } };
}

export function totals(h: Habits, field: keyof Day, now: number): [string, number][] {
  const oldest = dayOf(now - (KEEP_DAYS - 1) * DAY_MS), sum: Record<string, number> = {};
  for (const [d, v] of Object.entries(h.days)) if (d >= oldest) for (const [k, n] of Object.entries(v[field] || {})) sum[k] = (sum[k] || 0) + n;
  return Object.entries(sum).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export interface BoardNow { blocks: WidgetKind[]; links: Record<Group, string>; /** the bar length the board's first chart opens on, if it has a chart */ chartSec: number | null; /** which groups a block follows */ used: Group[] }

/** The one change to propose now, or none. `listed` are the markets that exist and `kinds` the blocks this version has. */
export function suggest(h: Habits, board: BoardNow, listed: string[], kinds: string[], now: number): Suggestion | null {
  return suggestAll(h, board, listed, kinds, now)[0] ?? null;
}

/** Every change the counts support, the strongest first: what trading says, then blocks, markets, bar lengths. */
export function suggestAll(h: Habits, board: BoardNow, listed: string[], kinds: string[], now: number): Suggestion[] {
  const out: Suggestion[] = [];
  const quiet = (key: string) => h.no[key] != null && now - h.no[key] < QUIET_DAYS * DAY_MS;
  const acts = Object.fromEntries(totals(h, "acts", now));
  const lacks = (b: WidgetKind) => kinds.includes(b) && !board.blocks.includes(b) && !quiet("add:" + b);
  // the trader trades and the board does not show what they hold, where it would be closed out, or the ticket they use
  if ((acts.open || 0) >= MIN_ORDERS && lacks("positions")) out.push({ key: "add:positions", do: "add", block: "positions", times: acts.open, from: "orders" });
  if ((acts.lev10 || 0) >= MIN_LEV && lacks("liq")) out.push({ key: "add:liq", do: "add", block: "liq", times: acts.lev10, from: "leverage" });
  if ((acts.swap || 0) >= MIN_SWAPS && lacks("swap") && !board.blocks.includes("token")) out.push({ key: "add:swap", do: "add", block: "swap", times: acts.swap, from: "swaps" });
  for (const [block, times] of totals(h, "blocks", now)) {
    if (times < MIN_BLOCK) break;
    const key = "add:" + block;
    if (!kinds.includes(block) || board.blocks.includes(block as WidgetKind) || quiet(key) || out.some((s) => s.key === key)) continue;
    out.push({ key, do: "add", block: block as WidgetKind, times });
  }
  const on = new Set(Object.values(board.links));
  const marketCounts = totals(h, "markets", now);
  for (const [symbol, times] of marketCounts) {
    if (times < MIN_MARKET) break;
    const key = "group:" + symbol;
    if (on.has(symbol) || !listed.includes(symbol) || quiet(key)) continue;
    // the group to give up: one no block follows, else the one whose market the trader used least (never group A)
    const count = (s: string) => marketCounts.find(([k]) => k === s)?.[1] || 0;
    const free = (["b", "c", "d"] as Group[]).filter((g) => !board.used.includes(g));
    const pool = free.length ? free : (["b", "c", "d"] as Group[]);
    const group = [...pool].sort((x, y) => count(board.links[x]) - count(board.links[y]) || y.localeCompare(x))[0];
    if (count(board.links[group]) >= times) continue;
    out.push({ key, do: "group", group, symbol, was: board.links[group], times });
    break;   // one market at a time: a second would be offered the same group
  }
  if (board.chartSec != null) for (const [sec, times] of totals(h, "bars", now)) {
    if (times < MIN_BAR) break;
    const key = "bar:" + sec;
    if (Number(sec) === board.chartSec || !BAR[Number(sec)] || quiet(key)) continue;
    out.push({ key, do: "bar", sec: Number(sec), times });
    break;
  }
  return out;
}

const BAR: Record<number, string> = { 1: "1-second", 15: "15-second", 60: "1-minute", 300: "5-minute", 900: "15-minute", 3600: "1-hour", 14400: "4-hour", 86400: "daily", 604800: "weekly" };

/** The proposal in words, with the count it comes from. */
export function suggestionWords(s: Suggestion, title: (k: WidgetKind) => string): { why: string; ask: string; yes: string } {
  if (s.do === "add" && s.from === "orders") return { why: "You placed " + s.times + " orders in the last two weeks, and this board does not show what you hold.", ask: "Add Positions: each one with its profit and the price that closes it?", yes: "Add " + title(s.block) };
  if (s.do === "add" && s.from === "leverage") return { why: s.times + " of your orders in the last two weeks used 10x or more.", ask: "Add the " + title(s.block) + ", which shows where positions near the price are closed out?", yes: "Add " + title(s.block) };
  if (s.do === "add" && s.from === "swaps") return { why: "You swapped tokens " + s.times + " times in the last two weeks, and this board has no ticket for it.", ask: "Add a " + title(s.block) + " block?", yes: "Add " + title(s.block) };
  if (s.do === "add") return { why: "You opened " + title(s.block) + " " + s.times + " times in the last two weeks, and this board does not have it.", ask: "Add it to this board?", yes: "Add " + title(s.block) };
  if (s.do === "group") return { why: "You went to " + s.symbol + " " + s.times + " times in the last two weeks, and it is not among your favourites.", ask: "Star " + s.symbol + ", so it is one press away at the top?", yes: "Use " + s.symbol };
  return { why: "You switched the chart to " + (BAR[s.sec] || s.sec + "-second") + " bars " + s.times + " times in the last two weeks.", ask: "Open this board's chart on " + (BAR[s.sec] || s.sec + "s") + " bars?", yes: "Use " + (BAR[s.sec] || s.sec + "s") };
}
