/**
 * Each person's rules in the bot: an alert ("SOL above 80": a message) or a prepared order ("when SOL is below 65,
 * a $100 long is ready to sign"). Checked against the live marks every few seconds; a rule that is reached is said
 * once and removed, as the terminal's own alerts are (features/alerts/model.ts does the crossing; this file only
 * adds what a rule does when it fires).
 */
import { alertProblem, due, type Alert } from "../../alerts/model.ts";
import { priceText, usdText, type Dir } from "./commands.ts";

export const RULES_MAX = 20;
export type RuleAction = { kind: "alert" } | { kind: "order"; side: "long" | "short"; usd: number };
export interface Rule { id: string; chat: number; symbol: string; dir: Dir; price: number; action: RuleAction; created: number }

const asAlert = (r: Rule): Alert => ({ id: r.id, symbol: r.symbol, price: r.price, dir: r.dir });

/** Why this rule cannot be set (the market's price now decides whether it is already crossed), or null. */
export function ruleProblem(rules: Rule[], symbol: string, dir: Dir, price: number, now: number | null, known: boolean): string | null {
  if (!known) return "There is no " + symbol + " market on Phoenix. /price lists what is there when you ask for one.";
  if (rules.length >= RULES_MAX) return "You have " + RULES_MAX + " rules. Remove one with /delete first.";
  const p = alertProblem(rules.map(asAlert), symbol, price, dir, now);
  return p ? p.replace(/^Pick a market$/, "Which market?").replace(/: remove one first$/, ". Remove one with /delete first.") + (p.endsWith(".") ? "" : ".") : null;
}

/** The rules reached at these prices, and the ones that stay. */
export function dueRules(rules: Rule[], priceOf: (symbol: string) => number | null | undefined): { hit: { rule: Rule; price: number }[]; left: Rule[] } {
  const byId = new Map(rules.map((r) => [r.id, r]));
  const d = due(rules.map(asAlert), priceOf);
  return { hit: d.hit.map((h) => ({ rule: byId.get(h.alert.id)!, price: h.price })), left: d.left.map((a) => byId.get(a.id)!) };
}

export function ruleWords(r: Rule): string {
  const when = r.symbol + " " + r.dir + " " + priceText(r.price);
  return r.action.kind === "alert" ? when + ": a message" : when + ": a " + usdText(r.action.usd) + " " + r.action.side + " ready to sign";
}
