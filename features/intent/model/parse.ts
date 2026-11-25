/**
 * An intent read from a sentence: the position the trader wants to end up holding, what they put in, and the limits
 * it must keep ("SOL 2x long without liquidation, 500 USDC", "달러로 연 10% 이상", "델타중립으로 펀딩 먹기"). Rules
 * first, in English and Korean, the same answer every time; what the rules cannot read goes to Scout, whose answer
 * is held to the same shape by `validIntent` or dropped. The trader always reads the intent in words (`intentWords`)
 * before anything is solved. Spec: claude/intent-engine-atomic-execution-spec-2026-11-17.md, B1–B2.
 */

export type Side = "long" | "short" | "neutral";
export type Pay = "SOL" | "USDC";
export interface Intent {
  exposure: { asset: string; side: Side; leverage: number };
  budget: { amount: number; pay: Pay } | null;
  limits: { noLiquidation?: boolean; maxLossPct?: number; minYieldPct?: number; horizon?: "hour" | "day" | "week" | "open" };
}
export const MAX_LEVERAGE = 5;

/** a Korean nickname as a word: Korean has no spaces inside words, so it counts only before a particle or a gap */
const ko = (w: string) => "(?:^|[\\s,.(/])" + w + "(?=$|[\\s,.)/]|\\d|(?:을|를|로|으로|이|가|은|는|에|도|만|롱|숏)(?![가-힣]))";
const NAMES: [RegExp, string][] = [
  [new RegExp("솔라나|\\bsolana\\b|" + ko("솔"), "i"), "SOL"],
  [new RegExp("비트코인|\\bbitcoin\\b|" + ko("비트"), "i"), "BTC"],
  [new RegExp("이더리움|\\bethereum\\b|" + ko("이더"), "i"), "ETH"],
  [/달러|스테이블|\bdollars?\b|\bstables?\b/i, "USD"],
];

const LONG = /\b(long|buy|bull(ish)?|up)\b|롱|매수|상승|오를|사고|사줘/i;
const SHORT = /\b(short|sell|bear(ish)?|down)\b|숏|매도|하락|내릴/i;
const NEUTRAL = /delta[\s-]?neutral|market[\s-]?neutral|\bhedged?\b|\bneutral\b|델타\s*중립|중립|헤지|funding (harvest|carry|farm)|harvest funding|펀딩\s*(비)?\s*(먹|수확|받)/i;
const NO_LIQ = /no[\s-]?liq(uidation)?|without (being )?liquidat|liquidation[\s-]?free|can'?t be liquidated|never liquidat|청산\s*(위험\s*)?(없|안|X)|청산되지\s*않/i;
const YIELD = /(\d+(?:\.\d+)?)\s*%\s*(?:apy|apr|a year|per year|yearly|yield|annual|이자|수익)|(?:연|연간|연이율|이자|수익률?)\s*(\d+(?:\.\d+)?)\s*%|(?:at least|earn(?:ing)?|make)\s*(\d+(?:\.\d+)?)\s*%/i;
const MAX_LOSS = /(?:max(?:imum)?|at most|no more than|lose (?:at most|no more than)|최대|손실)\s*(?:loss|손실)?\s*(\d+(?:\.\d+)?)\s*%|(\d+(?:\.\d+)?)\s*%\s*(?:max loss|stop|손절|이상\s*잃지)/i;
const LEVERAGE = /(\d+(?:\.\d+)?)\s*(?:x|×|배)(?![a-z])/i;
/** words that look like a ticker and are not one: what is paid, sizes, and filler after "buy" */
const NOT_TICKER = new Set(["USD", "USDC", "USDT", "SOL", "PERP", "MAX", "LONG", "SHORT", "BUY", "SELL", "SOME", "MORE", "THE", "IT", "NOW", "ME", "WITH", "FOR", "OF", "AND", "AN", "A", "AT", "TP", "SL", "APY", "APR", "K", "X", "NO", "DAY", "WEEK", "HOUR"]);
/**
 * A token named for buying when no listed market is: "$BONK", "buy wif", an all-caps word ("BONK 100 USDC 사줘").
 * Upper-cased; null when nothing reads as one. Whether it is a real token is the server's to find (token search).
 */
export function tickerOf(text: string): string | null {
  const ok = (w: string | undefined) => !!w && /^[A-Za-z][A-Za-z0-9]{1,9}$/.test(w) && !NOT_TICKER.has(w.toUpperCase());
  const dollar = /\$([A-Za-z][A-Za-z0-9]{1,9})\b/.exec(text)?.[1];
  if (ok(dollar)) return dollar!.toUpperCase();
  const after = /\b(?:buy|ape(?:\s+into)?|grab)\s+(?:some\s+|more\s+)?([A-Za-z][A-Za-z0-9]{1,9})\b/i.exec(text)?.[1];
  if (ok(after)) return after!.toUpperCase();
  for (const m of text.matchAll(/(?:^|[^A-Za-z0-9$])([A-Z][A-Z0-9]{1,9})(?![A-Za-z0-9])/g)) if (ok(m[1])) return m[1];
  return null;
}
const BUDGET = /\$\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?|(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(usdc|usd|dollars?|달러|불|sol|솔)(?![a-z])/i;

/** the asset named: a listed symbol as a word wins over a nickname, the first in the sentence wins among symbols */
function assetOf(text: string, symbols: string[]): string | null {
  let best: { at: number; s: string } | null = null;
  for (const s of symbols) {
    if (/^USDC?$/i.test(s)) continue;   // the dollar is what is paid, not what is held
    const m = new RegExp("(^|[^A-Za-z0-9])" + s.replace(/[^A-Za-z0-9]/g, "") + "(?![A-Za-z0-9])", "i").exec(text);
    if (m && s.length >= 2 && (!best || m.index < best.at)) best = { at: m.index, s: s.toUpperCase() };
  }
  if (best) return best.s;
  for (const [re, a] of NAMES) if (re.test(text)) return a;
  return null;
}

/**
 * The intent in a sentence, or null when the sentence is not one (a question, a board change, a lone ticker:
 * those keep their own paths). `missing` names what the trader still has to say (the budget, mostly).
 */
export function parseIntent(text: string, symbols: string[]): { intent: Intent; missing: ("budget" | "asset")[]; capped: boolean; token?: string } | null {
  const t = text.trim();
  if (!t || t.length > 300 || /\?$/.test(t) && !/(해줘|할래|싶어|원해)/.test(t)) return null;
  const neutral = NEUTRAL.test(t);
  const lev = LEVERAGE.exec(t);
  const yieldM = YIELD.exec(t);
  const lossM = MAX_LOSS.exec(t);
  const noLiq = NO_LIQ.test(t);
  let asset = assetOf(t, symbols);
  const side: Side | null = neutral ? "neutral" : SHORT.test(t) ? "short" : LONG.test(t) ? "long" : null;
  const minYieldPct = yieldM ? Number(yieldM[1] ?? yieldM[2] ?? yieldM[3]) : undefined;
  // something to hold, and a way to hold it: otherwise it is not an intent
  const shaped = side !== null || lev !== null || noLiq || minYieldPct !== undefined;
  if (!shaped) return null;
  if (!asset && minYieldPct !== undefined && side === null) asset = "USD";
  if (!asset && neutral) asset = "SOL";   // funding is harvested on the market the money-lego paper sized: SOL
  // a token that is not a listed market: bought on spot, if the server finds it and Scout clears it
  const token = !asset && !neutral ? tickerOf(t) : null;
  if (token) asset = token;
  if (!asset && !lev && !side) return null;
  let leverage = lev ? Number(lev[1]) : 1;
  const capped = leverage > MAX_LEVERAGE;
  leverage = Math.max(1, Math.min(MAX_LEVERAGE, leverage));
  const b = BUDGET.exec(t.replace(LEVERAGE, " "));
  let budget: Intent["budget"] = null;
  if (b) {
    const raw = Number(String(b[1] ?? b[3]).replace(/,/g, "")) * ((b[2] || b[4]) ? 1000 : 1);
    const unit = (b[5] || "").toLowerCase();
    const pay: Pay = /sol|솔/.test(unit) ? "SOL" : "USDC";
    if (raw > 0 && Number.isFinite(raw) && !(minYieldPct !== undefined && yieldM && b.index === yieldM.index)) budget = { amount: raw, pay };
  }
  const limits: Intent["limits"] = {};
  if (noLiq) limits.noLiquidation = true;
  if (minYieldPct !== undefined) limits.minYieldPct = minYieldPct;
  if (lossM) limits.maxLossPct = Number(lossM[1] ?? lossM[2]);
  if (/\b(an? hour|hourly|scalp)\b|한\s*시간|단타/i.test(t)) limits.horizon = "hour";
  else if (/\b(today|a day|day trade|intraday)\b|오늘|하루/i.test(t)) limits.horizon = "day";
  else if (/\b(this week|a week|weekly)\b|이번\s*주|일주일|한\s*주/i.test(t)) limits.horizon = "week";
  const intent: Intent = { exposure: { asset: asset || "SOL", side: side || (asset === "USD" ? "long" : "long"), leverage: asset === "USD" ? 1 : leverage }, budget, limits };
  const missing: ("budget" | "asset")[] = [];
  if (!asset) missing.push("asset");
  if (!budget) missing.push("budget");
  return { intent, missing, capped, ...(token ? { token } : {}) };
}

/** the intent as the trader reads it before anything is solved: "SOL, long, 2×, no liquidation, 500 USDC" */
export function intentWords(i: Intent): string {
  const e = i.exposure;
  const parts: string[] = [];
  if (e.asset === "USD") parts.push("Dollars" + (i.limits.minYieldPct ? ", earning at least " + i.limits.minYieldPct + "% a year" : ", earning"));
  else {
    parts.push(e.asset, e.side === "neutral" ? "delta-neutral, earning funding" : e.side);
    if (e.side !== "neutral") parts.push(e.leverage + "×");
  }
  if (i.limits.noLiquidation) parts.push("no liquidation");
  if (i.limits.maxLossPct) parts.push("lose at most " + i.limits.maxLossPct + "%");
  if (i.limits.minYieldPct && e.asset !== "USD") parts.push("at least " + i.limits.minYieldPct + "% a year");
  if (i.limits.horizon && i.limits.horizon !== "open") parts.push("for " + (i.limits.horizon === "hour" ? "an hour" : i.limits.horizon === "day" ? "a day" : "a week"));
  parts.push(i.budget ? i.budget.amount.toLocaleString("en-US", { maximumFractionDigits: 6 }) + " " + i.budget.pay : "amount not set");
  return parts.join(", ");
}

/** Scout's answer held to the shape: anything off is dropped, never repaired by guessing */
export function validIntent(v: unknown, symbols: string[]): Intent | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const e = o.exposure as Record<string, unknown> | undefined;
  if (!e || typeof e.asset !== "string") return null;
  const asset = e.asset.toUpperCase();
  if (asset !== "USD" && !symbols.map((s) => s.toUpperCase()).includes(asset)) return null;
  if (e.side !== "long" && e.side !== "short" && e.side !== "neutral") return null;
  const leverage = Number(e.leverage ?? 1);
  if (!Number.isFinite(leverage) || leverage < 1 || leverage > MAX_LEVERAGE) return null;
  let budget: Intent["budget"] = null;
  if (o.budget != null) {
    const b = o.budget as Record<string, unknown>;
    const amount = Number(b.amount);
    if (!(amount > 0) || (b.pay !== "SOL" && b.pay !== "USDC")) return null;
    budget = { amount, pay: b.pay };
  }
  const l = (o.limits || {}) as Record<string, unknown>;
  const limits: Intent["limits"] = {};
  if (l.noLiquidation === true) limits.noLiquidation = true;
  for (const k of ["maxLossPct", "minYieldPct"] as const) if (l[k] != null) { const n = Number(l[k]); if (!(n > 0 && n <= 1000)) return null; limits[k] = n; }
  if (l.horizon != null) { if (!["hour", "day", "week", "open"].includes(String(l.horizon))) return null; limits.horizon = l.horizon as Intent["limits"]["horizon"]; }
  return { exposure: { asset, side: e.side, leverage }, budget, limits };
}
