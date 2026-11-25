/**
 * Research data, fetched and cached by the worker: SEC filings for listed companies, DefiLlama for the protocol
 * behind a token, and our own registry / launch analysis for the token itself.
 *
 * Hosts are fixed: sec.gov, data.sec.gov, api.llama.fi. Nothing here calls Jupiter in the background — a token
 * the registry does not hold is looked up once, and only because a visitor asked for it.
 */
import "server-only";
import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { latestPoint, llamaByMint, ttm, yoy, type Fact, type LlamaFees, type LlamaProtocol, type ProtocolFacts, type StockFacts, type TokenFacts } from "@/features/asset/model/research";
import { tokenDetail, tokenKnown, tokenSupply } from "../../spot/server/tokens";
import { intelBrief } from "../../scout/server/intel";

const DIR = path.join(process.env.DATA_DIR || "/opt/everytick-terminal/data", "research");
// SEC and the statistical agencies refuse clients that do not say who they are
const UA = "everytick/1.0 (+https://everytick.xyz)";
const HOUR = 3600_000;

async function get<T>(url: string, timeoutMs = 25_000): Promise<T | null> {
  try {
    const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": UA, accept: "application/json" } });
    return r.ok ? ((await r.json()) as T) : null;
  } catch { return null; }
}
async function disk<T>(name: string): Promise<T | null> { try { return JSON.parse(await readFile(path.join(DIR, name), "utf8")) as T; } catch { return null; } }
async function keep(name: string, v: unknown) {
  try { await mkdir(DIR, { recursive: true }); const f = path.join(DIR, name); await writeFile(f + ".tmp", JSON.stringify(v)); await rename(f + ".tmp", f); } catch { /* memory only */ }
}

interface State {
  llama: { at: number; byMint: Map<string, ProtocolFacts> } | null; llamaBusy: Promise<void> | null;
  ciks: { at: number; map: Map<string, { cik: string; name: string }> } | null;
  stocks: Map<string, { at: number; facts: StockFacts }>; stockBusy: Map<string, Promise<StockFacts>>;
  secNext: number;
}
const fresh: State = { llama: null, llamaBusy: null, ciks: null, stocks: new Map(), stockBusy: new Map(), secNext: 0 };
const S: State = (globalThis as unknown as { __etResearch?: State }).__etResearch ??= fresh;

// ---- DefiLlama: one pass over the protocol list every twelve hours, only Solana-registered tokens are kept ----
async function loadLlama() {
  if (S.llama && Date.now() - S.llama.at < 12 * HOUR) return;
  S.llamaBusy ??= (async () => {
    try {
      if (!S.llama) { const saved = await disk<{ at: number; rows: [string, ProtocolFacts][] }>("llama.json"); if (saved?.rows?.length) S.llama = { at: saved.at, byMint: new Map(saved.rows) }; }
      if (S.llama && Date.now() - S.llama.at < 12 * HOUR) return;
      const q = "?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true&dataType=";
      const [protocols, fees, revenue] = await Promise.all([
        get<LlamaProtocol[]>("https://api.llama.fi/protocols", 60_000),
        get<{ protocols?: LlamaFees[] }>("https://api.llama.fi/overview/fees/solana" + q + "dailyFees", 40_000),
        get<{ protocols?: LlamaFees[] }>("https://api.llama.fi/overview/fees/solana" + q + "dailyRevenue", 40_000),
      ]);
      if (!Array.isArray(protocols) || !protocols.length) { if (S.llama) S.llama.at = Date.now() - 12 * HOUR + 15 * 60_000; return; }
      const byMint = llamaByMint(protocols, fees?.protocols || [], revenue?.protocols || []);
      S.llama = { at: Date.now(), byMint };
      void keep("llama.json", { at: S.llama.at, rows: [...byMint.entries()] });
    } finally { S.llamaBusy = null; }
  })();
  // the first load is worth waiting for (briefly); afterwards the old index answers while the new one loads
  if (!S.llama) await Promise.race([S.llamaBusy, new Promise((r) => setTimeout(r, 8000))]);
}

// the last good answer per token: when the token data source is busy the widget keeps its numbers (and says how old they are)
const lastToken = new Map<string, TokenFacts>();
const KEEP_MS = 30 * 60_000;

// However many visitors have a token open, a token the registry does not hold costs one lookup every two minutes.
const FRESH_MS = 120_000;
const looking = new Map<string, Promise<TokenFacts | null>>();

export function tokenFacts(mint: string): Promise<TokenFacts | null> {
  const held = lastToken.get(mint);
  if (held && Date.now() - held.at < FRESH_MS && !tokenKnown(mint)) return Promise.resolve(held);
  let p = looking.get(mint);
  if (!p) { p = readToken(mint).finally(() => looking.delete(mint)); looking.set(mint, p); }
  return p;
}

async function readToken(mint: string): Promise<TokenFacts | null> {
  const t = tokenKnown(mint) ?? (await tokenDetail(mint).catch(() => null));
  if (!t) { const old = lastToken.get(mint); return old && Date.now() - old.at < KEEP_MS ? old : null; }
  await loadLlama().catch(() => undefined);
  const supply = tokenSupply(mint), brief = intelBrief(mint);
  const facts: TokenFacts = {
    at: Date.now(),
    mint, symbol: t.symbol, name: t.name, icon: t.icon, verified: t.verified,
    price: t.price, mcap: t.mcap, fdv: t.fdv, liquidity: t.liquidity, holders: t.holders, change24h: t.change24h, vol24h: t.vol24h,
    // Jupiter's caps are supply × price, so a token the registry does not hold still gives its supply back
    circSupply: supply.circ ?? (t.mcap && t.price ? t.mcap / t.price : null), totalSupply: supply.total ?? (t.fdv && t.price ? t.fdv / t.price : null),
    top10Pct: t.top10_pct, devPct: t.dev_pct, risk: t.risk, createdAt: t.createdAt, launchpad: t.launchpad,
    insidersPct: brief?.insidersPct ?? null, kind: brief?.kind ?? null,
    protocol: S.llama?.byMint.get(mint) ?? null,
  };
  if (lastToken.size > 500) lastToken.delete(lastToken.keys().next().value as string);
  lastToken.set(mint, facts);
  return facts;
}

// ---- SEC filings ----------------------------------------------------------------------------------------------
async function sec<T>(url: string): Promise<T | null> {
  // SEC asks for at most ten requests a second; five keeps us well inside it
  const now = Date.now(), at = Math.max(now, S.secNext);
  S.secNext = at + 200;
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
  return get<T>(url);
}
async function cikOf(symbol: string): Promise<{ cik: string; name: string } | null> {
  if (!S.ciks || Date.now() - S.ciks.at > 7 * 24 * HOUR) {
    const j = await sec<Record<string, { cik_str: number; ticker: string; title: string }>>("https://www.sec.gov/files/company_tickers.json");
    if (j) S.ciks = { at: Date.now(), map: new Map(Object.values(j).map((x) => [x.ticker.toUpperCase(), { cik: String(x.cik_str).padStart(10, "0"), name: x.title }])) };
  }
  return S.ciks?.map.get(symbol.toUpperCase()) ?? null;
}
async function concept(cik: string, taxonomy: string, tag: string, unit: string): Promise<Fact[]> {
  const j = await sec<{ units?: Record<string, Fact[]> }>(`https://data.sec.gov/api/xbrl/companyconcept/CIK${cik}/${taxonomy}/${tag}.json`);
  return j?.units?.[unit] || [];
}
async function buildStock(symbol: string): Promise<StockFacts> {
  const none: StockFacts = { symbol, name: null, kind: "unknown", epsTtm: null, revenueTtm: null, netIncomeTtm: null, shares: null, asOf: null, revenueGrowth: null, filings: null };
  const id = await cikOf(symbol);
  if (!id) return none;
  const filings = "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=" + id.cik + "&type=10-Q";
  const eps = await concept(id.cik, "us-gaap", "EarningsPerShareDiluted", "USD/shares");
  // no US-GAAP earnings per share on file: a fund (no earnings at all) or a foreign filer (annual IFRS reports)
  if (!eps.length) {
    const foreign = (await concept(id.cik, "ifrs-full", "Revenue", "USD")).length > 0 || (await concept(id.cik, "ifrs-full", "ProfitLoss", "USD")).length > 0;
    return { ...none, name: id.name, kind: foreign ? "foreign" : "fund", filings };
  }
  let revenue = await concept(id.cik, "us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax", "USD");
  if (!ttm(revenue)) { const alt = await concept(id.cik, "us-gaap", "Revenues", "USD"); if (ttm(alt)) revenue = alt; }
  const income = await concept(id.cik, "us-gaap", "NetIncomeLoss", "USD");
  const e = ttm(eps), r = ttm(revenue), n = ttm(income);
  // diluted shares implied by the two figures (right for multi-class companies); the cover-page count otherwise
  let shares = e && n && e.value !== 0 && n.value / e.value > 0 ? n.value / e.value : null;
  if (shares == null) shares = latestPoint(await concept(id.cik, "dei", "EntityCommonStockSharesOutstanding", "shares"))?.value ?? null;
  return { symbol, name: id.name, kind: "company", epsTtm: e?.value ?? null, revenueTtm: r?.value ?? null, netIncomeTtm: n?.value ?? null, shares, asOf: e?.asOf ?? r?.asOf ?? null, revenueGrowth: yoy(revenue), filings };
}
/** Filing-based figures for a listed company; a day old at most, kept on disk across restarts. */
export async function stockFacts(symbol: string): Promise<StockFacts | null> {
  if (!/^[A-Z][A-Z0-9.]{0,6}$/.test(symbol)) return null;
  const hit = S.stocks.get(symbol);
  if (hit && Date.now() - hit.at < 24 * HOUR) return hit.facts;
  const busy = S.stockBusy.get(symbol);
  if (busy) return busy;
  const job = (async () => {
    if (!hit) { const saved = await disk<{ at: number; facts: StockFacts }>("sec-" + symbol + ".json"); if (saved?.facts && Date.now() - saved.at < 24 * HOUR) { S.stocks.set(symbol, saved); return saved.facts; } }
    const facts = await buildStock(symbol);
    // an unknown answer (SEC did not respond) is retried in ten minutes, not kept for a day
    const at = facts.kind === "unknown" ? Date.now() - 24 * HOUR + 10 * 60_000 : Date.now();
    S.stocks.set(symbol, { at, facts });
    if (facts.kind !== "unknown") void keep("sec-" + symbol + ".json", { at, facts });
    return facts;
  })().finally(() => S.stockBusy.delete(symbol));
  S.stockBusy.set(symbol, job);
  return job;
}
