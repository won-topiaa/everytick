/**
 * The listed companies by sector, and the US session clock. Shared by the Stocks page and the Stocks block of the
 * terminal, so a company sits in the same group in both.
 */
/** Sector map for the equity perps Phoenix lists. Unknown tickers land in "Other". */
export const SECTORS: Record<string, string[]> = {
  "AI & Semis": ["ANT", "NVDA", "AMD", "AVGO", "TSM", "ASML", "MU", "SKHY", "SNDK", "MRVL", "AMAT", "KLAC", "QCOM", "ARM", "INTC", "TXN", "CBRS", "CRWV", "NBIS", "IREN"],
  "Big Tech": ["AAPL", "MSFT", "GOOGL", "AMZN", "META", "NFLX", "ORCL", "IBM", "DELL", "PLTR", "NET", "CRWD", "TSLA", "BABA"],
  "Crypto equities": ["COIN", "MSTR", "HOOD", "CRCL"],
  "Health & consumer": ["LLY", "MRNA", "OPEN"],
  "Indexes & bonds": ["SPY", "QQQ", "TLT"],
  "Industrials": ["SPCX"],
};
export const ORDER = Object.keys(SECTORS);


/** The sectors that have at least one of these markets, in the order above; what fits none is "Other". */
export function sectorsOf(symbols: string[]): { name: string; symbols: string[] }[] {
  const have = new Set(symbols), seen = new Set<string>(), out: { name: string; symbols: string[] }[] = [];
  for (const name of ORDER) { const rows = SECTORS[name].filter((s) => have.has(s)); rows.forEach((s) => seen.add(s)); if (rows.length) out.push({ name, symbols: rows }); }
  const rest = symbols.filter((s) => !seen.has(s));
  if (rest.length) out.push({ name: "Other", symbols: rest });
  return out;
}

/** NYSE regular session 9:30–16:00 ET, extended 4:00–20:00 ET, weekdays. */
export function usSession(now: Date) {
  const et = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const day = et.getDay(), mins = et.getHours() * 60 + et.getMinutes();
  const weekend = day === 0 || day === 6;
  const regular = !weekend && mins >= 570 && mins < 960;
  const extended = !weekend && !regular && mins >= 240 && mins < 1200;
  let label = "Closed", tone: "open" | "ext" | "closed" = "closed";
  if (regular) { label = "Regular session"; tone = "open"; }
  else if (extended) { label = mins < 570 ? "Pre-market" : "After hours"; tone = "ext"; }
  // next open
  const next = new Date(et);
  if (regular) next.setHours(16, 0, 0, 0); else if (mins >= 570) { next.setDate(next.getDate() + 1); next.setHours(9, 30, 0, 0); } else next.setHours(9, 30, 0, 0);
  while (next.getDay() === 0 || next.getDay() === 6) next.setDate(next.getDate() + 1);
  const untilMin = Math.max(0, Math.round((next.getTime() - et.getTime()) / 60000));
  const h = Math.floor(untilMin / 60), m = untilMin % 60;
  return { label, tone, until: (regular ? "closes in " : "opens in ") + (h ? h + "h " : "") + m + "m", etTime: et.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" }) + " ET" };
}


/** "Earnings Nov 17" as a date: this year's, or next year's when that day is long past. Null when no date is said. */
export function earningsDate(s: string | null | undefined, now = new Date()): Date | null {
  if (!s) return null;
  const m = s.match(/([A-Z][a-z]{2}) (\d{1,2})/);
  if (!m) return null;
  const d = new Date(`${m[1]} ${m[2]} ${now.getFullYear()}`);
  if (Number.isNaN(d.getTime())) return null;
  if (d.getTime() < now.getTime() - 86400_000 * 60) d.setFullYear(d.getFullYear() + 1);
  return d;
}
/** The companies that report within `days` (and since yesterday), soonest first. */
export function earningsSoon<T extends { earnings: string | null }>(rows: T[], now = new Date(), days = 14): T[] {
  return rows.map((r) => ({ r, d: earningsDate(r.earnings, now) }))
    .filter((x): x is { r: T; d: Date } => !!x.d && x.d.getTime() - now.getTime() < days * 86400_000 && x.d.getTime() > now.getTime() - 86400_000)
    .sort((a, b) => a.d.getTime() - b.d.getTime()).map((x) => x.r);
}
