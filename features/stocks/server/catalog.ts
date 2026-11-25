/**
 * Every tokenized share on Solana. Which mints: Jupiter's verified list, kept where the mint is Token-2022 and its
 * mint authority is an issuer's (xStocks, Ondo; features/stocks/model/mint2022.ts). What each is: the mint account
 * itself, read by address from our own node (100 a call) and parsed here, so a share counts only when its own
 * on-chain metadata reads as the issuer's ("NVIDIA xStock", NVDAx) and its multiplier and pause come from the chain.
 * Why not the chain alone: finding an authority's mints is a getProgramAccounts, and our node keeps that index for
 * Phoenix only (measured 18 Nov 2026: refused for Token-2022; the whole-chain index does not fit its RAM).
 * Prices and pools come with the same list, one call every five minutes. Sectors by rule, else Scout, held to the
 * list. Kept on disk; the mint list is read again every six hours.
 */
import { issuerObservations } from "./issuerObservations";
import { contractDay, warmContractDays } from "./contractHistory";
import { savedCompositeDays } from "./equityCare";
import { dayReference, refreshReferences } from "./references";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ISSUERS, readStockMint, underlyingOf } from "@/features/stocks/model/mint2022";
import { byCompany, CATALOG_SECTORS, keepLabels, ruleSector, type CatalogRow, type Sector } from "@/features/stocks/model/catalog";
import { jupTagged, type RawToken } from "@/features/spot/server/tokens";
import { complete, modelConfig } from "@/features/scout/server/llm";

const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const NODE = process.env.NODE_RPC || "http://127.0.0.1:8899";
const STORE = path.join(process.env.DATA_DIR || "/opt/everytick-terminal/data", "stock-catalog.json");
const SCAN_MS = 6 * 3600_000, PRICE_MS = 5 * 60_000;

type Base = Omit<CatalogRow, "price" | "change24h" | "liquidity" | "volume24h" | "icon" | "sector">;
interface State { rows: Base[]; sectors: Record<string, Sector>; prices: Map<string, Pick<CatalogRow, "price" | "change24h" | "liquidity" | "volume24h" | "icon">>; scannedAt: number; pricedAt: number; started: boolean; error: string | null }
const G = globalThis as { __etStockCat?: State };
const S: State = G.__etStockCat ??= { rows: [], sectors: {}, prices: new Map(), scannedAt: 0, pricedAt: 0, started: false, error: null };

type Priced = Pick<CatalogRow, "price" | "change24h" | "liquidity" | "volume24h" | "icon">;
const pricedOf = (t: RawToken): Priced => { const st = t.stats24h as { priceChange?: number; buyVolume?: number; sellVolume?: number } | undefined;
  return { price: t.usdPrice ?? null, change24h: st?.priceChange != null ? st.priceChange / 100 : null, liquidity: t.liquidity ?? null, volume24h: st ? (st.buyVolume || 0) + (st.sellVolume || 0) : null, icon: t.icon ?? null }; };
/** the issuers' mints on Jupiter's verified list, and what the list says each trades at */
async function listed(): Promise<RawToken[]> {
  const by = new Set<string>(ISSUERS.map((i) => i.authority));
  return (await jupTagged("verified")).filter((t) => t.tokenProgram === TOKEN_2022 && !!t.mintAuthority && by.has(t.mintAuthority));
}
/** the mint accounts themselves, by address from our node; a call that fails leaves its hundred out of this pass */
async function readMints(mints: string[]): Promise<Base[]> {
  const out: Base[] = [];
  for (let i = 0; i < mints.length; i += 100) {
    const part = mints.slice(i, i + 100);
    try {
      const r = await fetch(NODE, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(20_000),
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [part, { encoding: "base64", commitment: "confirmed" }] }) });
      const j = await r.json() as { result?: { value: ({ owner: string; data: [string, string] } | null)[] } };
      (j.result?.value || []).forEach((a, k) => {
        if (!a || a.owner !== TOKEN_2022) return;
        const m = readStockMint(part[k], Buffer.from(a.data[0], "base64"));
        const issuer = m && ISSUERS.find((x) => x.authority === m.mintAuthority);
        const u = m && issuer ? underlyingOf(m, issuer) : null;
        if (m && issuer && u) out.push({ mint: m.mint, symbol: m.symbol, ticker: u.ticker, company: u.company, issuer: issuer.name, decimals: m.decimals, multiplier: m.multiplier, paused: m.paused });
      });
    } catch { /* this hundred next pass */ }
  }
  return out;
}

/** Scout names the sector of what the rules cannot place, eighty companies a call; a label off the list is dropped */
async function label(rows: Base[]) {
  const want = [...new Map(rows.filter((r) => !S.sectors[r.ticker] && !ruleSector(r.ticker, r.company)).map((r) => [r.ticker, r.company])).entries()];
  if (!want.length || !modelConfig()) return;
  for (let i = 0; i < want.length; i += 80) {
    const part = want.slice(i, i + 80);
    const said = await complete("You sort listed companies and funds (any country; a ticker ending .GB, .DE and so on is that market's) into sectors. Banks, insurers, brokers, payments and asset managers are Finance; software, internet platforms and hardware that are not chips are Big Tech; chips, chip equipment and AI infrastructure are AI & Semis; miners of and treasuries holding crypto are Crypto equities; retail, food, travel, autos and media are Consumer; telecoms are Communication; funds go by what they hold. Reply with one JSON object mapping each ticker to exactly one of: " + CATALOG_SECTORS.join(", ") + ". Nothing else.",
      part.map(([t, c]) => t + ": " + c).join("\n"), 1600, 30_000).catch(() => null);
    try { Object.assign(S.sectors, keepLabels(JSON.parse(said?.match(/\{[\s\S]*\}/)?.[0] || "{}"), part.map(([t]) => t))); } catch { /* next scan asks again */ }
  }
}

async function price() {
  if (!S.rows.length) { await scan(); return; }   // nothing yet (the first read failed): tried again, not in six hours
  try {
    const have = new Set(S.rows.map((r) => r.mint));
    for (const t of await listed()) if (have.has(t.id)) S.prices.set(t.id, pricedOf(t));
    S.pricedAt = Date.now();
  } catch { /* the last prices stay */ }
}

// STOCK_CATALOG=off keeps what is on disk and reads nothing.
const SCAN_ON = process.env.STOCK_CATALOG !== "off";
async function scan() {
  if (!SCAN_ON) { S.error = "scan off"; return; }
  try {
    const list = await listed();
    const all = await readMints(list.map((t) => t.id));
    // a pass that read far fewer than were listed (the node away) does not replace a fuller catalog
    if (all.length && all.length >= S.rows.length * 0.8) {
      S.rows = all; S.scannedAt = Date.now(); S.error = null;
      for (const t of list) S.prices.set(t.id, pricedOf(t));
      S.pricedAt = Date.now();
    } else S.error = "read " + all.length + " of " + list.length + " listed";
    await label(S.rows);
    await mkdir(path.dirname(STORE), { recursive: true });
    await writeFile(STORE, JSON.stringify({ at: S.scannedAt, rows: S.rows, sectors: S.sectors }));
  } catch (e) { S.error = String((e as Error).message || e); }
}

function start() {
  if (S.started) return;
  S.started = true;
  void (async () => {
    try { const j = JSON.parse(await readFile(STORE, "utf8")) as { at: number; rows: Base[]; sectors: Record<string, Sector> }; S.rows = j.rows || []; S.sectors = j.sectors || {}; S.scannedAt = j.at || 0; } catch { /* first boot */ }
    if (Date.now() - S.scannedAt > SCAN_MS || !S.rows.length) await scan();
    refreshReferences(S.rows);
    await price();
    // the first prices after a start: a pass that failed (the list is 5 MB and the budget is busy then) is tried
    // again in half a minute, not in five (seen 18 Nov: eight minutes with no share tradable after a release)
    for (let i = 0; i < 10 && !S.pricedAt; i++) { await new Promise((ok) => setTimeout(ok, 30_000)); await price(); }
    setInterval(() => { void scan(); }, SCAN_MS).unref?.();
    setInterval(() => { void price(); refreshReferences(S.rows); }, PRICE_MS).unref?.();
  })();
}

/** the catalog as served: one row a company, the other issuer's share beside it */
export function stockCatalog() {
  start();
  refreshReferences(S.rows);
  const composite=savedCompositeDays();
  const rows: CatalogRow[] = S.rows.map((r) => ({ ...r, dayReference: dayReference(r.symbol, r.issuer) ?? composite.get(r.ticker) ?? contractDay(r.ticker), sector: ruleSector(r.ticker, r.company) || S.sectors[r.ticker] || "Other", ...(S.prices.get(r.mint) || { price: null, change24h: null, liquidity: null, volume24h: null, icon: null }) }));
  const companies=byCompany(rows);
  const missing=companies.filter(r=>r.change24h==null && !r.dayReference);
  const liquid=missing.filter(r=>!r.paused && (r.liquidity||0)>0);
  warmContractDays([...liquid,...missing].map(r=>r.ticker),new Set(liquid.map(r=>r.ticker)));
  const observed=issuerObservations(liquid.filter(r=>r.issuer==="xStocks"));
  for(const r of missing) r.dayReference=observed.get(r.mint);
  return { scannedAt: S.scannedAt, pricedAt: S.pricedAt, mints: rows.length, companies, sectors: CATALOG_SECTORS, error: S.error };
}


/** Only issuer-verified catalog mints are eligible to supply a share chart. */
export function chartShares(ticker: string) {
  start();
  const rows = S.rows.filter(s => s.ticker === ticker);
  return rows.sort((a,b) => (S.prices.get(b.mint)?.liquidity ?? 0) - (S.prices.get(a.mint)?.liquidity ?? 0));
}
