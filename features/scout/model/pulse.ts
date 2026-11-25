import { AGENT } from "./brand.ts";
/** Structured Scout requests. Numbers are filled in from the live mark by the caller. */

export type Side = "long" | "short";

export interface OrderAsk {
  symbol: string;
  side: Side;
  leverage: number;
  marginUsd: number;
}

export interface OrderPlan {
  symbol: string;
  side: Side;
  leverage: number;
  marginUsd: number;
  notional: number;
  size: number;
  entry: number;
  takeProfit: number;
  stopLoss: number;
  liquidation: number | null;
  breakEven: number;
  phoenixFee: number;
  everytickFee: number;
  everytickBps: number | null;
}

export interface AlertAsk {
  symbol: string;
  kind: "price" | "funding" | "news";
  label: string;
  price?: number;
  dir?: "above" | "below";
}

export type Intent =
  | { kind: "order"; order: OrderAsk }
  | { kind: "lens"; symbol: string }
  | { kind: "options"; symbol: string }
  | { kind: "board" }
  | { kind: "whales"; symbol: string | null }
  | { kind: "alert"; alert: AlertAsk }
  | { kind: "open" };

export function parseIntent(raw: string, symbols: string[], focus: string): Intent {
  const text = raw.trim();
  if (!text) return { kind: "open" };
  const order = parseOrder(text, symbols, focus);
  if (order) return { kind: "order", order };
  const alert = parseAlert(text, symbols, focus);
  if (alert) return { kind: "alert", alert };
  if (/\b(options? board|all options|every options|which (markets|assets|coins|stocks) .*(flip|gamma|options))\b/i.test(text) || /옵션\s*보드/.test(text)) return { kind: "board" };
  if (/\b(whales?|big (players|money|traders|positions)|smart money|large (positions|holders))\b/i.test(text) || /고래|큰\s*손|세력/.test(text)) {
    const sym = symbols.find((s) => new RegExp("\\b" + s + "\\b", "i").test(text)) || (/\b(all|every|across|overall|market)\b|전체|모든/i.test(text) ? null : focus);
    return { kind: "whales", symbol: sym };
  }
  const options = parseOptions(text, symbols, focus);
  if (options) return { kind: "options", symbol: options };
  const lens = parseLens(text, symbols, focus);
  if (lens) return { kind: "lens", symbol: lens };
  return { kind: "open" };
}

export function planOrder(ask: OrderAsk, mark: number, dp: number, takerFee: number, feeBps: number | null, maxLeverage: number): OrderPlan | null {
  if (!(mark > 0) || !(ask.marginUsd > 0)) return null;
  const leverage = Math.min(Math.max(1, ask.leverage), Math.max(1, maxLeverage || ask.leverage));
  const notional = ask.marginUsd * leverage;
  const size = notional / mark;
  const entry = roundTo(mark, dp);
  const tpDist = ask.side === "long" ? 1.0034 : 0.9966;
  const slDist = ask.side === "long" ? 0.9966 : 1.0034;
  const takeProfit = roundTo(entry * tpDist, dp);
  const stopLoss = roundTo(entry * slDist, dp);
  const initial = 1 / leverage;
  const distance = Math.max(0, initial * 0.8);
  const liquidation = roundTo(ask.side === "long" ? entry * (1 - distance) : entry * (1 + distance), dp);
  const venue = Math.max(0, takerFee);
  const bps = feeBps != null && feeBps > 0 ? feeBps : 0;
  const phoenixFee = notional * venue;
  const everytickFee = (notional * bps) / 10_000;
  const breakEven = ask.side === "long"
    ? roundTo(entry * (1 + venue + venue + (bps / 10_000) * 2), dp)
    : roundTo(entry * (1 - venue - venue - (bps / 10_000) * 2), dp);
  return {
    symbol: ask.symbol, side: ask.side, leverage, marginUsd: ask.marginUsd, notional, size, entry,
    takeProfit, stopLoss, liquidation, breakEven, phoenixFee, everytickFee, everytickBps: feeBps,
  };
}

export function openReply() {
  return AGENT + " can draft an order, open a Lens, or set an alert. Name a side, a market, and a size, or ask what matters for a market.";
}

function parseOrder(text: string, symbols: string[], focus: string): OrderAsk | null {
  const sideMatch = text.match(/\b(long|short|buy|sell)\b/i);
  if (!sideMatch) return null;
  const money = text.match(/\$\s*([0-9][0-9,]*(?:\.[0-9]+)?)/);
  if (!money) return null;
  const marginUsd = Number(money[1].replace(/,/g, ""));
  if (!(marginUsd > 0)) return null;
  const levMatch = text.match(/\b([0-9]+(?:\.[0-9]+)?)x\b/i);
  const leverage = levMatch ? Number(levMatch[1]) : 5;
  const side: Side = /short|sell/i.test(sideMatch[1]) ? "short" : "long";
  const symbol = symbolNear(text, symbols) || focus;
  if (!symbol) return null;
  return { symbol, side, leverage, marginUsd };
}

function parseOptions(text: string, symbols: string[], focus: string): string | null {
  if (!/\b(gamma|gex|options?|call wall|put wall|max pain|skew|implied vol(atility)?|expected move|dealer)\b/i.test(text) && !/(감마|옵션|콜월|풋월|맥스\s*페인)/.test(text)) return null;
  return symbolNear(text, symbols) || symbolByName(text) || focus || null;
}

const NAMES: Record<string, string> = { bitcoin: "BTC", ether: "ETH", ethereum: "ETH", solana: "SOL", gold: "GOLD", silver: "SILVER", oil: "WTIOIL", crude: "WTIOIL", nvidia: "NVDA", tesla: "TSLA", "비트코인": "BTC", "이더": "ETH", "솔라나": "SOL", "금": "GOLD", "은": "SILVER", "원유": "WTIOIL" };
function symbolByName(text: string): string | null {
  for (const [name, sym] of Object.entries(NAMES)) if (new RegExp("(^|[^\\p{L}])" + name + "([^\\p{L}]|$)", "iu").test(text)) return sym;
  return null;
}

function parseLens(text: string, symbols: string[], focus: string): string | null {
  if (!/\b(lens|what matters|show me)\b/i.test(text)) return null;
  return symbolNear(text, symbols) || focus || null;
}

function parseAlert(text: string, symbols: string[], focus: string): AlertAsk | null {
  if (!/\balert\b/i.test(text)) return null;
  const symbol = symbolNear(text, symbols) || focus;
  if (!symbol) return null;
  if (/\bfunding\b/i.test(text)) return { symbol, kind: "funding", label: symbol + " funding" };
  if (/\bnews\b/i.test(text)) return { symbol, kind: "news", label: symbol + " news" };
  const priceMatch = text.match(/\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)/);
  const price = priceMatch ? Number(priceMatch[1].replace(/,/g, "")) : undefined;
  const dir = /\b(below|under)\b/i.test(text) ? "below" as const : "above" as const;
  return { symbol, kind: "price", label: symbol + (price ? " " + dir + " " + price : " price"), price, dir };
}

/** Use the live perp quote only for a short current-price or funding question about one named market. */
export function isQuoteQuestion(text: string, symbol: string) {
  const rest = text.toLowerCase().replace(symbol.toLowerCase(), "").replace(/[- ?!.]/g, " ").trim();
  if (!/\b(price|quote|funding)\b|시세|가격|펀딩|얼마/i.test(rest)) return false;
  return !rest.replace(/\b(what(?:['’]s)?|is|the|current|price|of|quote|funding|rate|for|now|today|perp)\b/g, "")
    .replace(/펀딩(?:비|율)?|지금|현재|시세|가격|얼마|인가요|야|은|는|이|가|어때/g, "").trim();
}

export function symbolNear(text: string, symbols: string[]): string | null {
  const ordered = [...symbols].sort((a, b) => b.length - a.length);
  for (const symbol of ordered) {
    if (new RegExp("\\b" + symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(text)) return symbol;
  }
  return null;
}

function roundTo(n: number, dp: number) {
  const f = Math.pow(10, Math.max(0, dp));
  return Math.round(n * f) / f;
}
