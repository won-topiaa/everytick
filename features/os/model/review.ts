/**
 * Scout reviews how the trader uses the terminal and proposes changes to it. This is where the language model is
 * let near the terminal's own shape, so the model's part is kept narrow:
 *
 *  · it is given counts (markets, blocks, bar lengths, how many orders and swaps), the board as it is, and a list
 *    of the changes that are possible right now, each with an id. No wallet address, no sizes, no prices.
 *  · it answers with ids from that list and one sentence of reason each. Anything else is thrown away
 *    (`parseReview`): the model cannot invent a change, a block or a market.
 *  · nothing is applied until the trader accepts a proposal, like every other change to the terminal.
 *
 * Without a model, or when its answer cannot be read, the review is the rules' own list (habits.suggestAll).
 */
import type { WidgetKind } from "../../workspace/model.ts";
import { totals, type BoardNow, type Group, type Habits, type Suggestion } from "./habits.ts";
import { systemFor } from "../../scout/model/harness.ts";

export interface Usage { markets: [string, number][]; blocks: [string, number][]; bars: [string, number][]; orders: number; highLeverage: number; noStop: number; swaps: number; days: number }
export type Change =
  | { id: string; do: "add"; block: WidgetKind }
  | { id: string; do: "group"; group: Group; symbol: string; was: string }
  | { id: string; do: "bar"; sec: number }
  | { id: string; do: "board"; goal: string; name: string; blocks: WidgetKind[]; shape?: "trade" };
export interface Proposed { change: Change; why: string }

export const REVIEW_MAX = 3;
const BARS = [60, 300, 900, 3600, 14400];
const BAR_NAME: Record<number, string> = { 60: "1-minute", 300: "5-minute", 900: "15-minute", 3600: "1-hour", 14400: "4-hour" };

/** What leaves the device for a review: counts over the last two weeks, the most used first, nothing else. */
export function usageOf(h: Habits, now: number): Usage {
  const acts = Object.fromEntries(totals(h, "acts", now));
  return { markets: totals(h, "markets", now).slice(0, 8), blocks: totals(h, "blocks", now).slice(0, 8), bars: totals(h, "bars", now).slice(0, 4), orders: acts.open || 0, highLeverage: acts.lev10 || 0, noStop: acts.nostop || 0, swaps: acts.swap || 0, days: Object.keys(h.days).length };
}

/** Is there enough to review: a few days of use, or some trading? */
export function enough(u: Usage): boolean {
  const n = (list: [string, number][]) => list.reduce((s, [, c]) => s + c, 0);
  return u.orders + u.swaps >= 2 || n(u.markets) + n(u.blocks) + n(u.bars) >= 8;
}

/** Every change that is possible on this board now. The model chooses among these and nothing else. */
export function possible(board: BoardNow, usage: Usage, listed: string[], catalogue: { kind: WidgetKind; title: string }[], goals: { id: string; name: string; blocks: WidgetKind[]; shape?: "trade" }[]): Change[] {
  const out: Change[] = [];
  for (const b of catalogue) if (!board.blocks.includes(b.kind)) out.push({ id: "add:" + b.kind, do: "add", block: b.kind });
  const on = new Set(Object.values(board.links));
  const free = (["d", "c", "b"] as Group[]).filter((g) => !board.used.includes(g));
  const count = (s: string) => usage.markets.find(([k]) => k === s)?.[1] || 0;
  const pool = free.length ? free : (["d", "c", "b"] as Group[]);
  const group = [...pool].sort((x, y) => count(board.links[x]) - count(board.links[y]))[0];
  for (const [symbol] of usage.markets) if (!on.has(symbol) && listed.includes(symbol)) out.push({ id: "group:" + symbol, do: "group", group, symbol, was: board.links[group] });
  if (board.chartSec != null) for (const sec of BARS) if (sec !== board.chartSec) out.push({ id: "bar:" + sec, do: "bar", sec });
  for (const g of goals) out.push({ id: "board:" + g.id, do: "board", goal: g.id, name: g.name, blocks: g.blocks, ...(g.shape ? { shape: g.shape } : {}) });
  return out;
}

/** The system text of this task: the one harness (features/scout/model/harness.ts). */
export const REVIEW_SYSTEM = systemFor("review");

const describe = (c: Change, title: (k: WidgetKind) => string, blurb: (k: WidgetKind) => string): string =>
  c.do === "add" ? `${c.id} — add the ${title(c.block)} block (${blurb(c.block)})`
    : c.do === "group" ? `${c.id} — put ${c.symbol} in group ${c.group.toUpperCase()} in place of ${c.was}`
      : c.do === "bar" ? `${c.id} — open the chart on ${BAR_NAME[c.sec] || c.sec + "s"} bars`
        : `${c.id} — make a new board "${c.name}": ${c.blocks.map(title).join(", ")}`;

/** What the model reads. */
export function reviewPrompt(u: Usage, board: BoardNow, changes: Change[], title: (k: WidgetKind) => string, blurb: (k: WidgetKind) => string, lang = "English"): string {
  const list = (rows: [string, number][], name: (k: string) => string = (k) => k) => rows.length ? rows.map(([k, n]) => name(k) + " " + n).join(", ") : "none";
  return [
    "Language: " + lang,
    "Last two weeks (" + u.days + " day" + (u.days === 1 ? "" : "s") + " with activity):",
    "- markets gone to (an order counts 3): " + list(u.markets),
    "- blocks added or opened: " + list(u.blocks, (k) => title(k as WidgetKind) || k),
    "- chart bar lengths chosen: " + list(u.bars, (k) => BAR_NAME[Number(k)] || k + "s"),
    "- orders sent: " + u.orders + (u.orders ? " (" + u.highLeverage + " at 10x or more, " + u.noStop + " without a stop)" : ""),
    "- token swaps sent: " + u.swaps,
    "The board now: " + (board.blocks.map(title).join(", ") || "empty") + ". Groups: A " + board.links.a + ", B " + board.links.b + ", C " + board.links.c + ", D " + board.links.d + "." + (board.chartSec ? " Chart opens on " + (BAR_NAME[board.chartSec] || board.chartSec + "s") + " bars." : ""),
    "Possible changes:",
    ...changes.map((c) => describe(c, title, blurb)),
  ].join("\n");
}

/** The model's answer, checked: only ids from the list, each once, at most three, a reason of a sane length. Anything else is dropped. */
export function parseReview(text: string | null | undefined, changes: Change[]): Proposed[] {
  if (!text) return [];
  const a = text.indexOf("["), b = text.lastIndexOf("]");
  if (a < 0 || b <= a) return [];
  let rows: unknown;
  try { rows = JSON.parse(text.slice(a, b + 1)); } catch { return []; }
  if (!Array.isArray(rows)) return [];
  const out: Proposed[] = [], seen = new Set<string>();
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const id = (r as { id?: unknown }).id, why = (r as { why?: unknown }).why;
    if (typeof id !== "string" || typeof why !== "string" || seen.has(id)) continue;
    const change = changes.find((c) => c.id === id);
    const reason = why.replace(/<[^>]*>/g, "").replace(/[*_#`<>]+/g, "").replace(/\s+/g, " ").trim();
    if (!change || reason.length < 8) continue;
    seen.add(id);
    out.push({ change, why: reason.length > 220 ? reason.slice(0, 217).trimEnd() + "…" : reason });
    if (out.length >= REVIEW_MAX) break;
  }
  return out;
}

/** The rules' own proposals in the same form, for a review without a model. */
export function fromRules(list: Suggestion[], words: (s: Suggestion) => { why: string }): Proposed[] {
  return list.slice(0, REVIEW_MAX).map((s) => ({ change: s.do === "add" ? { id: s.key, do: "add", block: s.block } : s.do === "group" ? { id: s.key, do: "group", group: s.group, symbol: s.symbol, was: s.was } : { id: s.key, do: "bar", sec: s.sec }, why: words(s).why }));
}

/** A proposal in words, for its row and its button. */
export function changeWords(c: Change, title: (k: WidgetKind) => string): { what: string; yes: string } {
  if (c.do === "add") return { what: "Add " + title(c.block), yes: "Add" };
  if (c.do === "group") return { what: "Star " + c.symbol + " in your favourites", yes: "Use " + c.symbol };
  if (c.do === "bar") return { what: "Open the chart on " + (BAR_NAME[c.sec] || c.sec + "s") + " bars", yes: "Use it" };
  return { what: "Make a new board “" + c.name + "”: " + c.blocks.map(title).join(", "), yes: "Make it" };
}
