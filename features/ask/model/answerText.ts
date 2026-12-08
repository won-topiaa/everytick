/** Remove provenance/permission boilerplate without hiding uncertainty or the required trading caveats. */
export function cleanAnswerText(text: string, omitChartCommentary = false): string {
  const withoutLabel = text.replace(/\(\s*DATA\s*(?:기준|as of)\s*([^)]*)\)/gi, "($1)");
  if (omitChartCommentary && /차트|가격|주가|\bchart\b|\bprices?\b|\bDATA\b/i.test(withoutLabel)) return "";
  if (omitChartCommentary && /과거\s*(?:공시|보도|기사)[\s\S]*미래\s*(?:성과|수익)[\s\S]*보장|past (?:filings|news|reports)[\s\S]*future (?:performance|returns)/i.test(withoutLabel)) return "";
  if (/(?:DATA|(?:차트\s*)?데이터)[\s\S]*(?:무관|아닌|아니라|별개)|DATA[\s\S]*(?:없습니다|없으므로)|(?:unrelated to|separate from|not (?:in|from|part of)|rather than)[\s\S]*(?:DATA|chart data)|(?:DATA|chart data)[\s\S]*(?:does not|doesn't|unrelated|not contain)/i.test(withoutLabel)) return "";
  if (/(?:차트|chart|DATA)[\s\S]*(?:뉴스|기사|공시|news|filings)[\s\S]*(?:직접\s*(?:연결|관련)[\s\S]*(?:아니|않)|무관|별개|unrelated|not related)/i.test(withoutLabel)) return "";
  if (/검색[\s\S]*(?:할까요|해드릴까요|원하시면|필요하지|하지\s*않았)|(?:would you like|shall I|may I|with your permission)[\s\S]*(?:search|look up)|(?:search|look up)[\s\S]*if you (?:like|want)|(?:search|searching)[\s\S]*(?:unnecessary|not needed|not necessary)/i.test(withoutLabel)) return "";
  return withoutLabel.replace(/(?:참고로\s*)?\bDATA(?:의|에 있는|에 포함된)\s*/g, "")
    .replace(/(?:according to|based on) DATA[,:\s]*/gi, "")
    .replace(/\bDATA\b/g, "chart data");
}

/** Hold incomplete sentences so even boilerplate split across model chunks cannot reach the client. */
export class AnswerText {
  private pending = "";
  private readonly omitChartCommentary: boolean;
  constructor(omitChartCommentary = false) { this.omitChartCommentary = omitChartCommentary; }
  push(text: string): string {
    this.pending += text;
    let output = "";
    for (let match = /[.!?。！？](?=\s)|\n{2,}/.exec(this.pending); match; match = /[.!?。！？](?=\s)|\n{2,}/.exec(this.pending)) {
      const end = match.index + match[0].length;
      output += cleanAnswerText(this.pending.slice(0, end), this.omitChartCommentary);
      this.pending = this.pending.slice(end);
    }
    return output;
  }
  finish(): string {
    const text = cleanAnswerText(this.pending, this.omitChartCommentary);
    this.pending = "";
    return text;
  }
}
