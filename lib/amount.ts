/**
 * A number as a person types or pastes it, read the way they meant it.
 *
 * "1,234.5" is one thousand two hundred and thirty-four and a half; so is "1 234,5" from a keyboard that writes
 * decimals with a comma. The fields used to drop every comma before reading, which made "1,5" fifteen: ten times
 * the size a trader who writes decimals that way had typed (scripts/feel-conventions.mjs, 18 Nov 2026).
 *
 * The rule: with both marks, the last one is the decimal point. With commas only, they group thousands when every
 * group after the first is exactly three digits ("1,234", "12,345,678") and one comma followed by one, two or four
 * and more digits is a decimal point ("1,5", "0,25", "1,2345"). With dots only, a dot is a decimal point. What fits
 * neither is not a number (NaN), so a field can say so instead of guessing. Pure.
 */
export function parseAmount(text: string | number | null | undefined): number {
  if (typeof text === "number") return text;
  const s = amountText(text);
  if (s == null) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * The same reading as digits and one point ("1 234,5" → "1234.5"), for the places that must not pass through a
 * float on the way to the chain: token units as a bigint, a decimal string a venue reads. Null when it is not a number.
 */
export function amountText(text: string | null | undefined): string | null {
  const t = String(text ?? "").trim().replace(/[\s _]/g, "").replace(/^\$/, "");
  if (!t) return null;
  if (!/^[+-]?[\d.,]+$/.test(t) || !/\d/.test(t)) return null;
  const commas = (t.match(/,/g) || []).length, dots = (t.match(/\./g) || []).length;
  if (commas && dots) {
    const point = Math.max(t.lastIndexOf(","), t.lastIndexOf("."));
    const other = t[point] === "," ? "." : ",";
    if (t.slice(point + 1).includes(other) || (t[point] === "," ? commas : dots) > 1) return null;
    return t.slice(0, point).split(other).join("") + "." + t.slice(point + 1);
  }
  if (commas) {
    if (/^[+-]?\d{1,3}(,\d{3})+$/.test(t)) return t.replace(/,/g, "");
    return commas === 1 ? t.replace(",", ".") : null;
  }
  return dots > 1 ? null : t;
}

/**
 * What an amount field keeps as it is typed into. The fields used to delete every character but digits and the point,
 * so the comma of "1,5" vanished and the field read 15 with nothing said (the swap ticket: 1,5 SOL was quoted as 15;
 * scripts/feel-flow.mjs, 18 Nov 2026). A comma typed is the decimal mark of the keyboard it came from and is kept
 * as a point. More than one character arriving at once is a paste, read whole by the rule above ("1,234.5" → "1234.5").
 * `prev` is what the field held before. Pure.
 */
export function typedAmount(raw: string, prev = ""): string {
  const t = String(raw ?? "").replace(/[^\d.,]/g, "");
  const onePoint = (v: string) => { const at = v.indexOf("."); return at < 0 ? v : v.slice(0, at + 1) + v.slice(at + 1).replace(/\./g, ""); };
  if (!t.includes(",")) return onePoint(t);
  if (Math.abs(t.length - prev.length) > 1) { const whole = amountText(t); if (whole != null) return whole; }
  return onePoint(t.replace(/,/g, "."));
}
