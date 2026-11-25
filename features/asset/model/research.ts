/**
 * Research: the numbers behind an asset that a price chart does not show.
 *
 *  - listed companies: trailing-twelve-month earnings, revenue and the valuation they imply, computed from the
 *    company's own SEC filings (XBRL "company concept" data);
 *  - DeFi tokens: the protocol behind the token (value locked, fees, revenue) from DefiLlama, matched by the
 *    token's mint address — never by name or ticker, which anyone can copy.
 *
 * Pure: parsing and arithmetic only. Fetching and caching live in features/asset/server/research.ts.
 */

// ---- SEC filings ------------------------------------------------------------------------------------------
/** One reported value from a filing: the period it covers, when it was filed, in which form. */
export interface Fact { start?: string; end: string; val: number; filed: string; form?: string }
const DAY = 86_400_000;
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/**
 * Trailing twelve months of a flow (EPS, revenue, net income) from the periods a company has reported.
 * Filers report Q1–Q3 and the full year, never Q4 on its own, so Q4 is the year minus its three quarters.
 * A period restated in a later filing (a stock split restates per-share figures) takes the latest value.
 * Returns null unless four consecutive quarters ending within the last 14 months are found.
 */
export function ttm(facts: Fact[], now = Date.now()): { value: number; asOf: string; quarters: { end: string; val: number }[] } | null {
  const latest = new Map<string, Fact>();
  for (const f of facts) {
    if (!f.start || !f.end || !Number.isFinite(f.val)) continue;
    const k = f.start + "|" + f.end, cur = latest.get(k);
    if (!cur || f.filed > cur.filed) latest.set(k, f);
  }
  const all = [...latest.values()];
  const quarters = all.filter((f) => { const d = days(f.start!, f.end); return d >= 80 && d <= 100; }).map((f) => ({ start: f.start!, end: f.end, val: f.val }));
  for (const y of all.filter((f) => { const d = days(f.start!, f.end); return d >= 350 && d <= 380; })) {
    const inside = quarters.filter((q) => q.start >= y.start! && q.end <= y.end);
    // exactly the first three quarters of that year, none of them the last one
    const three = inside.filter((q) => days(q.end, y.end) > 60);
    if (three.length !== 3 || inside.some((q) => days(q.end, y.end) <= 60)) continue;
    const last = three.sort((a, b) => (a.end < b.end ? -1 : 1))[2];
    quarters.push({ start: new Date(Date.parse(last.end) + DAY).toISOString().slice(0, 10), end: y.end, val: y.val - three.reduce((s, q) => s + q.val, 0) });
  }
  const sorted = quarters.sort((a, b) => (a.end < b.end ? -1 : 1));
  const four = sorted.slice(-4);
  if (four.length < 4) return null;
  for (let i = 1; i < 4; i++) { const gap = days(four[i - 1].end, four[i].end); if (gap < 80 || gap > 100) return null; }
  if (now - Date.parse(four[3].end) > 14 * 30 * DAY) return null;
  return { value: four.reduce((s, q) => s + q.val, 0), asOf: four[3].end, quarters: four.map((q) => ({ end: q.end, val: q.val })) };
}
/** The most recent value of a point-in-time figure (shares outstanding). */
export function latestPoint(facts: Fact[]): { value: number; asOf: string } | null {
  const ok = facts.filter((f) => Number.isFinite(f.val) && f.val > 0).sort((a, b) => (a.end < b.end ? -1 : a.end > b.end ? 1 : a.filed < b.filed ? -1 : 1));
  const last = ok[ok.length - 1];
  return last ? { value: last.val, asOf: last.end } : null;
}

/** a major crypto asset's own figures (features/asset/server/coins.ts) */
export interface CoinFacts {
  symbol: string; name: string; rank: number | null; price: number | null; mcap: number | null; fdv: number | null; volume24h: number | null;
  circulating: number | null; total: number | null; max: number | null; ath: number | null; athAt: string | null; at: number;
}
export interface StockFacts {
  symbol: string; name: string | null;
  kind: "company" | "foreign" | "fund" | "unknown";      // foreign filers and funds do not report quarterly US-GAAP earnings
  epsTtm: number | null; revenueTtm: number | null; netIncomeTtm: number | null;
  shares: number | null;        // diluted shares implied by net income / EPS, or the cover-page count
  asOf: string | null;          // end of the latest quarter used
  revenueGrowth: number | null; // latest quarter against the same quarter a year before, as a fraction
  filings: string | null;       // where to read them
}
/** Valuation at a price: the only inputs are the filing figures and the price we trade at. */
export function valuation(f: Pick<StockFacts, "epsTtm" | "revenueTtm" | "netIncomeTtm" | "shares">, price: number | null) {
  const cap = price != null && f.shares ? price * f.shares : null;
  return {
    marketCap: cap,
    pe: price != null && f.epsTtm != null && f.epsTtm > 0 ? price / f.epsTtm : null,
    ps: cap != null && f.revenueTtm && f.revenueTtm > 0 ? cap / f.revenueTtm : null,
    margin: f.netIncomeTtm != null && f.revenueTtm && f.revenueTtm > 0 ? f.netIncomeTtm / f.revenueTtm : null,
  };
}
/** Latest quarter against the quarter four back, from a list long enough to hold both. */
export function yoy(facts: Fact[]): number | null {
  const latest = new Map<string, Fact>();
  for (const f of facts) { if (!f.start) continue; const d = days(f.start, f.end); if (d < 80 || d > 100) continue; const cur = latest.get(f.end); if (!cur || f.filed > cur.filed) latest.set(f.end, f); }
  const q = [...latest.values()].sort((a, b) => (a.end < b.end ? -1 : 1));
  const last = q[q.length - 1];
  if (!last) return null;
  const prior = q.find((x) => { const d = days(x.end, last.end); return d >= 350 && d <= 380; });
  return prior && prior.val > 0 ? last.val / prior.val - 1 : null;
}

// ---- DefiLlama --------------------------------------------------------------------------------------------
export interface LlamaProtocol { name?: string; slug?: string; symbol?: string; address?: string | null; tvl?: number | null; category?: string; url?: string; twitter?: string | null; github?: string[] | null; parentProtocol?: string | null }
export interface LlamaFees { name?: string; slug?: string; total24h?: number | null; total7d?: number | null; total30d?: number | null; parentProtocol?: string | null }
export interface ProtocolFacts {
  name: string; slugs: string[]; categories: string[]; url: string | null;
  tvl: number | null; fees30d: number | null; revenue30d: number | null; fees24h: number | null;
  products: { name: string; category: string | null; tvl: number | null }[];
}
const title = (s: string) => s.replace(/^parent#/, "").split("-").map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(" ");
/**
 * Protocols by Solana mint. A project lists every product it runs under the same token (Jupiter: aggregator,
 * perps, lend …); they are summed. The match is the token address the project itself registered.
 */
export function llamaByMint(protocols: LlamaProtocol[], fees: LlamaFees[], revenue: LlamaFees[]): Map<string, ProtocolFacts> {
  const groups = new Map<string, LlamaProtocol[]>();
  for (const p of protocols) {
    const a = typeof p.address === "string" && p.address.startsWith("solana:") ? p.address.slice(7) : null;
    if (!a || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a) || !p.slug) continue;
    groups.set(a, [...(groups.get(a) || []), p]);
  }
  const bySlug = (rows: LlamaFees[]) => new Map(rows.filter((r) => r.slug).map((r) => [r.slug!, r]));
  const f = bySlug(fees), r = bySlug(revenue);
  const sum = (slugs: string[], m: Map<string, LlamaFees>, k: "total24h" | "total30d") => { let s = 0, any = false; for (const g of slugs) { const v = m.get(g)?.[k]; if (typeof v === "number" && Number.isFinite(v)) { s += v; any = true; } } return any ? s : null; };
  const out = new Map<string, ProtocolFacts>();
  for (const [mint, list] of groups) {
    const sorted = list.slice().sort((a, b) => (b.tvl || 0) - (a.tvl || 0));
    const parent = sorted.find((p) => p.parentProtocol)?.parentProtocol;
    const slugs = sorted.map((p) => p.slug!);
    const tvls = sorted.map((p) => p.tvl).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    out.set(mint, {
      name: sorted.length > 1 && parent ? title(parent) : sorted[0].name || sorted[0].slug!,
      slugs, categories: [...new Set(sorted.map((p) => p.category).filter((c): c is string => !!c))].slice(0, 6),
      url: (sorted[0].url || "").split("?")[0] || null,
      tvl: tvls.length ? tvls.reduce((s, v) => s + v, 0) : null,
      fees30d: sum(slugs, f, "total30d"), revenue30d: sum(slugs, r, "total30d"), fees24h: sum(slugs, f, "total24h"),
      products: sorted.slice(0, 8).map((p) => ({ name: p.name || p.slug!, category: p.category || null, tvl: typeof p.tvl === "number" ? p.tvl : null })),
    });
  }
  return out;
}

export interface TokenFacts {
  at: number;                   // when these numbers were read (ms)
  mint: string; symbol: string; name: string; icon: string | null; verified: boolean;
  price: number | null; mcap: number | null; fdv: number | null; liquidity: number | null; holders: number | null;
  change24h: number | null; vol24h: number | null;
  circSupply: number | null; totalSupply: number | null;
  top10Pct: number | null; devPct: number | null; risk: number | null; createdAt: number | null; launchpad: string | null;
  insidersPct: number | null; kind: "tech" | "project" | "meme" | null;        // our own launch analysis, when it has run
  protocol: ProtocolFacts | null;
}
/** Ratios a holder asks about: how much is still to come to market, and what the price pays for. */
export function tokenRatios(t: Pick<TokenFacts, "mcap" | "fdv" | "circSupply" | "totalSupply" | "liquidity" | "protocol">) {
  const p = t.protocol;
  return {
    floatPct: t.circSupply != null && t.totalSupply ? Math.min(100, (t.circSupply / t.totalSupply) * 100) : t.mcap != null && t.fdv ? Math.min(100, (t.mcap / t.fdv) * 100) : null,
    liqToMcap: t.liquidity != null && t.mcap ? t.liquidity / t.mcap : null,
    mcapToTvl: t.mcap != null && p?.tvl ? t.mcap / p.tvl : null,
    // annualised from the last 30 days
    priceToFees: t.mcap != null && p?.fees30d && p.fees30d > 0 ? t.mcap / (p.fees30d * (365 / 30)) : null,
    priceToRevenue: t.mcap != null && p?.revenue30d && p.revenue30d > 0 ? t.mcap / (p.revenue30d * (365 / 30)) : null,
  };
}
