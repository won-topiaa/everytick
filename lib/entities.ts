/**
 * The text of a feed, as its writer typed it.
 *
 * A headline arrives with its punctuation spelled as HTML entities, and some feeds spell them twice
 * ("&amp;#x2018;Nvidia&amp;#x2019;s turmoil…"). Only five named ones were turned back, so the News front's lead read
 * "&#x2018;Nvidia&#x2019;s turmoil has me spooked&#x2019;" in 24 px type (19 Nov 2026). Numbered entities (decimal
 * and hex) and the named ones a headline uses are turned back, twice over for the feeds that encode twice; a code
 * that is not a character a headline can carry (a control, a surrogate) is dropped rather than shown.
 */
const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", euro: "€", pound: "£", yen: "¥", cent: "¢",
  copy: "©", reg: "®", trade: "™", deg: "°", middot: "·", bull: "•", times: "×", eacute: "é", uuml: "ü", ouml: "ö",
};
function once(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (all, body: string) => {
    if (body[0] !== "#") { const hit = NAMED[body.toLowerCase()]; return hit ?? all; }
    const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    if (!Number.isFinite(code) || code < 32 || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff) return "";
    return String.fromCodePoint(code);
  });
}
export function decodeEntities(s: string): string {
  const first = once(s);
  return first === s ? s : once(first);
}
