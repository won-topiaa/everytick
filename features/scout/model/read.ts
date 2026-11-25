/**
 * Scout's read of one market: what the model is given, and what is said when there is no model.
 *
 * The model writes sentences; it is never the source of a number. Every figure it may use is in `factLines`,
 * measured by our own services at the moment of asking, and a fact we do not have is left out instead of being
 * guessed. `plainRead` says the same facts in fixed sentences, for a server without a model or a model that
 * did not answer, so the block is never empty because of the model.
 */
import { systemFor } from "./harness.ts";

export interface MarketFacts {
  symbol: string; name?: string | null;
  mark: number | null; changePct: number | null; volumeUsd: number | null;
  /** funding for one interval, in percent, and the same as a yearly rate */
  fundingPct: number | null; fundingYearPct: number | null;
  /** large accounts we track on this market */
  whaleLongUsd: number | null; whaleShortUsd: number | null;
  /** what liquidates below the mark (longs) and above it (shorts), and the nearest level */
  liqBelowUsd: number | null; liqAboveUsd: number | null; nearestLiq: { price: number; side: "long" | "short"; awayPct: number } | null;
  callWall: number | null; putWall: number | null; gammaFlip: number | null; expectedMove: number | null;
  headlines: string[];
}

/** The system text of this task: the one harness (features/scout/model/harness.ts). */
export const READ_SYSTEM = systemFor("market");

const usd = (n: number) => { const a = Math.abs(n); return a >= 1e9 ? "$" + (n / 1e9).toFixed(1) + "B" : a >= 1e6 ? "$" + (n / 1e6).toFixed(1) + "M" : a >= 1e3 ? "$" + Math.round(n / 1e3) + "K" : "$" + Math.round(n); };
const pct = (n: number, dp = 2) => (n >= 0 ? "+" : "−") + Math.abs(n).toFixed(dp) + "%";
const has = (n: number | null | undefined): n is number => n != null && Number.isFinite(n);

/** Phoenix supplies percentage points per interval, the same unit shown on its ticket. */
export function fundingFacts(rate: number | null, seconds: number | null) {
  const fundingPct = has(rate) ? rate : null;
  return { fundingPct, fundingYearPct: fundingPct != null && has(seconds) && seconds > 0 ? fundingPct * 31_536_000 / seconds : null };
}

/** The facts as lines for the model: only those we have. */
export function factLines(f: MarketFacts, price: (n: number) => string, lang = "English"): string {
  const out: string[] = ["Language: " + lang, "Market: " + f.symbol + (f.name && f.name !== f.symbol ? " (" + f.name + ")" : "") + " perpetual"];
  if (has(f.mark)) out.push("Price: " + price(f.mark) + (has(f.changePct) ? ", " + pct(f.changePct) + " in 24h" : ""));
  if (has(f.volumeUsd) && f.volumeUsd > 0) out.push("24h volume: " + usd(f.volumeUsd));
  if (has(f.fundingPct)) out.push("Funding: " + pct(f.fundingPct, 4) + " per interval" + (has(f.fundingYearPct) ? " (" + pct(f.fundingYearPct, 0) + " a year); " + (f.fundingPct === 0 ? "no funding transfer" : f.fundingPct > 0 ? "longs pay shorts" : "shorts pay longs") : ""));
  if (has(f.whaleLongUsd) && has(f.whaleShortUsd) && f.whaleLongUsd + f.whaleShortUsd > 0) out.push("Large accounts tracked: " + usd(f.whaleLongUsd) + " long, " + usd(f.whaleShortUsd) + " short");
  if (has(f.liqBelowUsd) && has(f.liqAboveUsd) && f.liqBelowUsd + f.liqAboveUsd > 0) out.push("Liquidations of those accounts: " + usd(f.liqBelowUsd) + " of longs below the price, " + usd(f.liqAboveUsd) + " of shorts above it");
  if (f.nearestLiq) out.push("Nearest liquidation level: " + price(f.nearestLiq.price) + " (" + f.nearestLiq.side + "s, " + f.nearestLiq.awayPct.toFixed(1) + "% away)");
  const opt = [has(f.callWall) ? "call wall " + price(f.callWall) : "", has(f.putWall) ? "put wall " + price(f.putWall) : "", has(f.gammaFlip) ? "gamma flip " + price(f.gammaFlip) : "", has(f.expectedMove) ? "expected move ±" + price(f.expectedMove) : ""].filter(Boolean);
  if (opt.length) out.push("Options: " + opt.join(", "));
  for (const h of f.headlines.slice(0, 3)) out.push("Headline: " + h.slice(0, 140));
  return out.join("\n");
}

/** Are there enough facts to say anything: a price and at least one other thing? */
export function readable(f: MarketFacts): boolean {
  if (!has(f.mark)) return false;
  return has(f.changePct) || has(f.fundingPct) || (has(f.whaleLongUsd) && has(f.whaleShortUsd)) || !!f.nearestLiq || has(f.callWall) || has(f.putWall);
}

/** The same facts in fixed sentences: what the block says without a model. */
export function plainRead(f: MarketFacts, price: (n: number) => string, lang = "en"): string {
  if (!has(f.mark)) return "";
  if (lang === "ko") {
    const rows = [f.symbol + " 기준가는 " + price(f.mark) + (has(f.changePct) ? ", 24시간 변동은 " + pct(f.changePct) : "") + "입니다."];
    if (has(f.whaleLongUsd) && has(f.whaleShortUsd) && f.whaleLongUsd + f.whaleShortUsd > 0) rows.push("추적 중인 대형 계정은 롱 " + usd(f.whaleLongUsd) + ", 숏 " + usd(f.whaleShortUsd) + "입니다.");
    if (f.nearestLiq) rows.push("가장 가까운 추적 청산가는 " + price(f.nearestLiq.price) + "로 기준가에서 " + f.nearestLiq.awayPct.toFixed(1) + "% 떨어져 있습니다.");
    if (has(f.fundingPct)) rows.push("구간 펀딩은 " + pct(f.fundingPct, 4) + (f.fundingPct === 0 ? "로 지급액이 없습니다." : f.fundingPct > 0 ? "로 롱이 숏에 지급합니다." : "로 숏이 롱에 지급합니다."));
    if (has(f.putWall) || has(f.callWall)) rows.push([has(f.putWall) ? "풋 월 " + price(f.putWall) : "", has(f.callWall) ? "콜 월 " + price(f.callWall) : ""].filter(Boolean).join(", ") + "입니다.");
    return rows.join(" ");
  }
  const s: string[] = [];
  s.push(f.symbol + " is at " + price(f.mark) + (has(f.changePct) ? ", " + pct(f.changePct) + " in 24 hours" : "") + ".");
  if (has(f.whaleLongUsd) && has(f.whaleShortUsd) && f.whaleLongUsd + f.whaleShortUsd > 0) {
    const lean = f.whaleLongUsd === f.whaleShortUsd ? "are evenly split" : f.whaleLongUsd > f.whaleShortUsd ? "lean long" : "lean short";
    s.push("Large accounts " + lean + ": " + usd(f.whaleLongUsd) + " long against " + usd(f.whaleShortUsd) + " short.");
  }
  if (f.nearestLiq) s.push("The nearest liquidation level is " + price(f.nearestLiq.price) + ", " + f.nearestLiq.awayPct.toFixed(1) + "% away, where " + f.nearestLiq.side + "s are closed out" + (has(f.liqBelowUsd) && has(f.liqAboveUsd) ? " (" + usd(f.liqBelowUsd) + " of longs below the price, " + usd(f.liqAboveUsd) + " of shorts above)" : "") + ".");
  if (has(f.fundingPct)) s.push("Funding is " + pct(f.fundingPct, 4) + " an interval" + (has(f.fundingYearPct) ? " (" + pct(f.fundingYearPct, 0) + " a year)" : "") + ": " + (f.fundingPct === 0 ? "no funding transfer" : f.fundingPct > 0 ? "longs pay shorts" : "shorts pay longs") + ".");
  const walls = [has(f.putWall) ? "put wall " + price(f.putWall) : "", has(f.callWall) ? "call wall " + price(f.callWall) : "", has(f.gammaFlip) ? "gamma flip " + price(f.gammaFlip) : ""].filter(Boolean);
  if (walls.length) s.push("Options levels: " + walls.join(", ") + ".");
  return s.join(" ");
}

/** A model's answer made safe to show: one paragraph, no markup, not longer than the block holds. */
export function tidy(text: string | null | undefined, max = 700): string {
  const t = (text || "").replace(/[*_#`>]+/g, "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max), stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("。"));
  return stop > max * 0.5 ? cut.slice(0, stop + 1) : cut.trimEnd() + "…";
}
