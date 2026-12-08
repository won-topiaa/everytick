/** What the web search actually showed: result titles, URLs, page dates and cited text. */
export interface Evidence { text: string; sec: boolean }

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?";
const DATE = `(?:\\d{4}[-./]\\d{1,2}[-./]\\d{1,2}|\\d{4}년\\s*\\d{1,2}월(?:\\s*\\d{1,2}일)?|${MONTH}\\s+(?:\\d{1,2},?\\s+)?\\d{4}|\\d{1,2}\\s+${MONTH}\\s+\\d{4})`;
const FORM = "(?:10-Q|10-K|8-K|6-K|20-F|40-F|S-1|S-3|S-4|F-1|F-3|DRS(?:/A)?|FWP|424B\\d|DEF\\s*14A|(?:SC\\s*)?13[DG])";
const FILING_WORD = /공시|서류|보고서|신고서|\bfil(?:ing|ed)\b|\bdisclosure|\bSEC\b/i;
const pad = (n: string) => n.padStart(2, "0");

/** Normalise a full or month-level date to YYYY-MM(-DD); never guesses a missing part. */
function dateKey(value: string): string | null {
  let m = /(\d{4})[-./](\d{1,2})[-./](\d{1,2})/.exec(value);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = /(\d{4})년\s*(\d{1,2})월(?:\s*(\d{1,2})일)?/.exec(value);
  if (m) return `${m[1]}-${pad(m[2])}` + (m[3] ? `-${pad(m[3])}` : "");
  m = /([A-Za-z]{3})[a-z]*\.?\s+(?:(\d{1,2}),?\s+)?(\d{4})/.exec(value) || null;
  if (m && MONTHS.includes(m[1].toLowerCase())) return `${m[3]}-${pad(String(MONTHS.indexOf(m[1].toLowerCase()) + 1))}` + (m[2] ? `-${pad(m[2])}` : "");
  m = /(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})/.exec(value);
  if (m && MONTHS.includes(m[2].toLowerCase())) return `${m[3]}-${pad(String(MONTHS.indexOf(m[2].toLowerCase()) + 1))}-${pad(m[1])}`;
  return null;
}
const evidenceDates = (e: Evidence) => [...e.text.matchAll(new RegExp(DATE, "gi"))].map((m) => dateKey(m[0])).filter((d): d is string => !!d);
const dateShown = (value: string, e: Evidence) => {
  const key = dateKey(value);
  return !!key && evidenceDates(e).some((d) => d === key || d.startsWith(key + "-"));
};
const formShown = (form: string, e: Evidence) =>
  new RegExp(`(?<![A-Za-z0-9])${form.replace(/\s+/g, "\\s*").replace("/", "\\/")}(?![A-Za-z0-9])`, "i").test(e.text);

/**
 * In a searched answer, a filing's form type or date must be one the search results show. Otherwise it is
 * narrowed to "an SEC filing" rather than attaching a type or date (from DATA headlines or a guess) to a source.
 */
export function supportFilingClaims(text: string, e: Evidence): string {
  const ko = /[가-힣]/.test(text);
  const generic = ko ? (e.sec ? "SEC 공시" : "공시") : (e.sec ? "SEC filing" : "filing");
  const koForm = new RegExp(`(?:(${DATE})\\s*(?:에|일에)?\\s*(?:제출(?:된|한)|공개(?:된|한)|발표(?:된|한)|낸|나온)?\\s*)?(?:SEC\\s*)?(?:Form\\s*)?(${FORM})(?:\\s*(?:분기\\s*|연간\\s*|정기\\s*)?(?:보고서|서류|공시|신고서|문서))?`, "gi");
  const enForm = new RegExp(`(\\b(?:the|a|an|its|their)\\s+)?(?:(?:latest|recent|quarterly|annual)\\s+)?(?:SEC\\s+)?(?:Form\\s+)?(${FORM})(?![A-Za-z0-9])(?:\\s+(?:filing|report|quarterly report|annual report|prospectus|document))?(?:,?\\s+(?:filed|dated|submitted|published)\\s+(?:on\\s+|in\\s+)?(${DATE}))?`, "gi");
  let out = ko
    ? text.replace(koForm, (all, date: string | undefined, form: string) =>
      !formShown(form, e) ? generic
        : date && !dateShown(date, e) ? all.replace(new RegExp(`^${DATE}\\s*(?:에|일에)?\\s*(?:제출(?:된|한)|공개(?:된|한)|발표(?:된|한)|낸|나온)?\\s*`, "i"), "") : all)
    : text.replace(enForm, (all, det: string | undefined, form: string, date: string | undefined, offset: number, whole: string) => {
      if (formShown(form, e)) return date && !dateShown(date, e) ? all.replace(new RegExp(`,?\\s+(?:filed|dated|submitted|published)\\s+(?:on\\s+|in\\s+)?${date.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), "") : all;
      if (/'s\s+$/.test(whole.slice(0, offset))) return generic;
      const phrase = (e.sec ? "an " : "a ") + generic;
      return det && /^[A-Z]/.test(det) ? phrase[0].toUpperCase() + phrase.slice(1) : phrase;
    });
  if (!FILING_WORD.test(out)) return out;
  const unshown = (date: string) => !dateShown(date, e);
  out = out.replace(new RegExp(`\\s*\\(\\s*(${DATE})\\s*\\)`, "gi"), (all, date: string) => unshown(date) ? "" : all)
    .replace(new RegExp(`(${DATE})\\s*(?:에|일에)?\\s*(?:제출(?:된|한)|공개(?:된|한)|발표(?:된|한)|낸|나온)?\\s*(?=(?:SEC\\s*)?(?:\\S+\\s*)?(?:공시|서류|보고서|신고서))`, "gi"), (all, date: string) => unshown(date) ? "" : all)
    .replace(new RegExp(`,?\\s+(?:filed|dated|submitted|published)\\s+(?:on\\s+|in\\s+)?(${DATE})`, "gi"), (all, date: string) => unshown(date) ? "" : all);
  return out;
}

/** A generic "past documents do not guarantee the future" line, not a sourced risk or a required chart caveat. */
const GENERIC_FUTURE_CAVEAT = /(?:과거|이전|기존)\s*(?:의\s*)?(?:공시|보도|기사|서류|문서|자료|발표)[\s\S]*(?:보장|담보|다를\s*수|달라질\s*수)|(?:공시|보도|기사|서류|문서|자료|발표|계획|프로젝트)[\s\S]*(?:미래|향후|앞으로)[\s\S]*(?:보장|담보)|\b(?:past|previous)\s+(?:filings?|news|reports?|documents?|disclosures?|announcements?)\b[\s\S]*(?:guarantee|promise|assure|may differ)|\b(?:filings?|news|reports?|documents?|disclosures?|announcements?|plans?|project)\b[\s\S]*\bfuture\b[\s\S]*(?:guarantee|promise|assure)|(?:이는|이것은|이\s*내용은)[^.。]*(?:자료|서류|공시|보도|기사)[^.。]*(?:계획|목표)[^.。]*(?:이며|일\s*뿐)[^.。]*(?:아닙니다|않습니다|보장)|\b(?:these|this) (?:are|is) (?:the )?(?:plans?|targets?|goals?)\b[^.]*\b(?:not|no)\b[^.]*\b(?:guarantee|reflect|show|indicate)/i;
const ATTRIBUTED = /밝혔|밝힌|설명했|따르면|경고했|위험\s*요인|\b(?:stated|said|says|warned|according to|risk factors?)\b/i;
const CHART_CAVEAT = /패턴|구간|차트|\bzones?\b|\bpatterns?\b|\bchart\b/i;

/** "This information is based on SEC filings, and ..." adds nothing the source list doesn't show; keep only what follows. */
const PROVENANCE_LEAD = /\s*(?:다만\s*|참고로\s*)?이\s*(?:정보|내용|답변)[은는]\s*[^.。]*?(?:근거한|기반한|바탕으로\s*한)\s*것(?:이며|이고|으로),?\s*|\s*(?:Note that\s+)?this (?:information|answer) is based on [^.;]*?(?:,\s*and|;)\s*/gi;
const PROVENANCE_ONLY = /^\s*(?:다만\s*|참고로\s*)?이\s*(?:정보|내용|답변)[은는]\s*[^.。]*?(?:근거한|기반한|바탕으로\s*한)\s*것입니다[.。]?\s*$|^\s*(?:Note that\s+)?this (?:information|answer) is based on [^.;,]*\.?\s*$/i;

/** Remove provenance/permission boilerplate without hiding uncertainty or the required trading caveats. */
export function cleanAnswerText(text: string, omitChartCommentary = false, keepRiskCaveats = false): string {
  const withoutLabel = text.replace(/\(\s*DATA\s*(?:기준|as of)\s*([^)]*)\)/gi, "($1)");
  // A company-only (searched) answer must not lean on or point at the screen's headlines instead of its sources.
  if (omitChartCommentary && /차트|가격|주가|화면|헤드라인|\bchart\b|\bprices?\b|\bDATA\b|\bheadlines?\b|\bon[- ]screen\b/i.test(withoutLabel)) return "";
  if (!keepRiskCaveats && GENERIC_FUTURE_CAVEAT.test(withoutLabel) && !CHART_CAVEAT.test(withoutLabel) && !ATTRIBUTED.test(withoutLabel)) return "";
  if (/(?:DATA|(?:차트\s*)?데이터)[\s\S]*(?:무관|아닌|아니라|별개)|DATA[\s\S]*(?:없습니다|없으므로)|(?:unrelated to|separate from|not (?:in|from|part of)|rather than)[\s\S]*(?:DATA|chart data)|(?:DATA|chart data)[\s\S]*(?:does not|doesn't|unrelated|not contain)/i.test(withoutLabel)) return "";
  if (/(?:차트|chart|DATA)[\s\S]*(?:뉴스|기사|공시|news|filings)[\s\S]*(?:직접\s*(?:연결|관련)[\s\S]*(?:아니|않)|무관|별개|unrelated|not related)/i.test(withoutLabel)) return "";
  if (/검색[\s\S]*(?:할까요|해드릴까요|원하시면|필요하지|하지\s*않았)|(?:would you like|shall I|may I|with your permission)[\s\S]*(?:search|look up)|(?:search|look up)[\s\S]*if you (?:like|want)|(?:search|searching)[\s\S]*(?:unnecessary|not needed|not necessary)/i.test(withoutLabel)) return "";
  if (PROVENANCE_ONLY.test(withoutLabel)) return "";
  return withoutLabel.replace(PROVENANCE_LEAD, (all, offset: number, whole: string) => offset === whole.search(/\S/) ? "" : " ")
    .replace(/^(\s*)([a-z])/, (_, space: string, letter: string) => space + letter.toUpperCase())
    .replace(/(?:참고로\s*)?\bDATA(?:의|에 있는|에 포함된)\s*/g, "")
    .replace(/(?:according to|based on) DATA[,:\s]*/gi, "")
    .replace(/\bDATA\b/g, "chart data");
}

/** Hold incomplete sentences so even boilerplate split across model chunks cannot reach the client. */
export class AnswerText {
  private pending = "";
  private readonly omitChartCommentary: boolean;
  private readonly keepRiskCaveats: boolean;
  /** Set once search results arrive; filing types and dates are then checked against them. */
  evidence: Evidence | null = null;
  constructor(omitChartCommentary = false, keepRiskCaveats = false) {
    this.omitChartCommentary = omitChartCommentary;
    this.keepRiskCaveats = keepRiskCaveats;
  }
  private clean(text: string): string {
    const cleaned = cleanAnswerText(text, this.omitChartCommentary, this.keepRiskCaveats);
    return this.evidence && cleaned ? supportFilingClaims(cleaned, this.evidence) : cleaned;
  }
  push(text: string): string {
    this.pending += text;
    let output = "";
    for (let match = /[.!?。！？](?=\s)|\n{2,}/.exec(this.pending); match; match = /[.!?。！？](?=\s)|\n{2,}/.exec(this.pending)) {
      const end = match.index + match[0].length;
      output += this.clean(this.pending.slice(0, end));
      this.pending = this.pending.slice(end);
    }
    return output;
  }
  finish(): string {
    const text = this.clean(this.pending);
    this.pending = "";
    return text;
  }
}
