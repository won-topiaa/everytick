import "server-only";
import { analyse, newYorkToUtc, parseDeribit, parseOcc, scaleLevels, usOptionsOpen, type Contract, type Levels } from "@/features/asset/model/options/math";
import { live } from "../../perps/server/live";
import { ensureLiveMarkets, liveMarkets } from "../../perps/server/marketlist";
import { ROLE, WEB_URL } from "../../../lib/server/role";
import { shared } from "../../../lib/server/shared";

/**
 * Option chains for the perps we list, read from public venues and held in memory.
 * Crypto: Deribit (live snapshot). Stocks, ETFs and commodity proxies: Cboe delayed quotes.
 * A chain is fetched at most once per TTL; concurrent readers share one request and keep the last
 * good snapshot when a refresh fails.
 */

type Venue = "Deribit" | "Cboe";
interface Route { venue: Venue; currency?: string; prefix?: string; index?: string; ticker?: string; proxy?: boolean }

const DERIBIT: Record<string, Route> = {
  BTC: { venue: "Deribit", currency: "BTC", prefix: "BTC", index: "btc_usd" },
  ETH: { venue: "Deribit", currency: "ETH", prefix: "ETH", index: "eth_usd" },
  SOL: { venue: "Deribit", currency: "USDC", prefix: "SOL_USDC", index: "sol_usdc" },
  XRP: { venue: "Deribit", currency: "USDC", prefix: "XRP_USDC", index: "xrp_usdc" },
  AVAX: { venue: "Deribit", currency: "USDC", prefix: "AVAX_USDC", index: "avax_usdc" },
  HYPE: { venue: "Deribit", currency: "USDC", prefix: "HYPE_USDC", index: "hype_usdc" },
};
/** perps whose options trade on an ETF; levels are scaled into the perp's price */
const PROXY: Record<string, string> = { GOLD: "GLD", SILVER: "SLV", WTIOIL: "USO", COPPER: "CPER", EURUSD: "FXE", GBPUSD: "FXB" };
/** a listed chain whose price is this far from our perp is a different instrument */
const MISMATCH = 0.2;

const DERIBIT_TTL = 45_000;
const CBOE_TTL_OPEN = 5 * 60_000;
const CBOE_TTL_CLOSED = 30 * 60_000;
const MISS_TTL = 6 * 3600_000;
const TIMEOUT = 12_000;
const MAX_DAYS = 120;

export interface Chain {
  venue: Venue;
  ticker: string;
  contracts: Contract[];
  /** underlying price on the venue at snapshot time */
  price: number;
  /** when the venue's prices were taken (ms) */
  asof: number;
  fetched: number;
}

interface Slot { chain: Chain | null; error: string | null; at: number; retryAt: number; pending: Promise<Chain | null> | null; miss: boolean }
const slots = shared("optionSlots", () => new Map<string, Slot>());
const books = shared("optionBooks", () => new Map<string, { at: number; pending: Promise<any[]> | null; rows: any[] | null }>());

export function routeFor(symbol: string): Route | null {
  const s = symbol.toUpperCase();
  if (DERIBIT[s]) return DERIBIT[s];
  if (PROXY[s]) return { venue: "Cboe", ticker: PROXY[s], proxy: true };
  const row = liveMarkets().find((r) => r.symbol === s);
  if (row && row.category === "Stocks" && /^[A-Z]{1,5}$/.test(s)) return { venue: "Cboe", ticker: s };
  // a company we list no perp for (a tokenized share's: KO, MCD, JPM…): its own listed chain, by its ticker. A ticker
  // with no chain is remembered as a miss for six hours; the number of tickers ever asked about is bounded.
  if (!row && /^[A-Z]{1,5}$/.test(s) && (slots.has("Cboe:" + s) || slots.size < 3000)) return { venue: "Cboe", ticker: s };
  return null;
}

async function getJson(url: string): Promise<any> {
  const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT), headers: { accept: "application/json", "user-agent": "everytick-terminal" } });
  if (r.status === 404) { const e = new Error("not listed"); (e as any).miss = true; throw e; }
  if (!r.ok) throw new Error(url.split("?")[0] + " " + r.status);
  return r.json();
}

/** one Deribit book summary per currency, shared by every symbol that settles in it */
async function deribitBook(currency: string): Promise<any[]> {
  const b = books.get(currency) || { at: 0, pending: null, rows: null };
  books.set(currency, b);
  if (b.rows && Date.now() - b.at < DERIBIT_TTL) return b.rows;
  if (!b.pending) {
    b.pending = getJson("https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=" + currency + "&kind=option")
      .then((j) => { b.rows = Array.isArray(j?.result) ? j.result : []; b.at = Date.now(); return b.rows!; })
      .finally(() => { b.pending = null; });
  }
  return b.pending;
}

async function loadDeribit(r: Route): Promise<Chain> {
  const [rows, idx] = await Promise.all([
    deribitBook(r.currency!),
    getJson("https://www.deribit.com/api/v2/public/get_index_price?index_name=" + r.index).catch(() => null),
  ]);
  const now = Date.now();
  const contracts: Contract[] = [];
  let stamp = 0;
  let under = 0;
  for (const row of rows) {
    const p = parseDeribit(String(row.instrument_name || ""));
    if (!p || p.prefix !== r.prefix) continue;
    const t = (p.expiry - now) / (365 * 864e5);
    const iv = Number(row.mark_iv) / 100;
    const oi = Number(row.open_interest) || 0;
    if (!(t > 0) || !(iv > 0) || t * 365 > MAX_DAYS) continue;
    const fwd = Number(row.underlying_price) || 0;
    if (!under && fwd > 0) under = fwd;
    stamp = Math.max(stamp, Number(row.creation_timestamp) || 0);
    contracts.push({ k: p.k, t, exp: p.exp, call: p.call, oi, iv, fwd: fwd || under });
  }
  const price = Number(idx?.result?.index_price) || under;
  if (!contracts.length || !(price > 0)) throw new Error("no " + r.prefix + " options");
  return { venue: "Deribit", ticker: r.prefix!, contracts, price, asof: stamp || now, fetched: now };
}

async function loadCboe(ticker: string): Promise<Chain> {
  const j = await getJson("https://cdn.cboe.com/api/global/delayed_quotes/options/" + encodeURIComponent(ticker) + ".json");
  const d = j?.data;
  const price = Number(d?.current_price) || Number(d?.close) || 0;
  if (!d || !Array.isArray(d.options) || !(price > 0)) { const e = new Error("not listed"); (e as any).miss = true; throw e; }
  const now = Date.now();
  const asof = newYorkToUtc(String(d.last_trade_time || "")) || now;
  const contracts: Contract[] = [];
  for (const o of d.options) {
    const p = parseOcc(String(o.option || ""));
    if (!p || p.root !== ticker) continue;
    const t = (p.expiry - now) / (365 * 864e5);
    const iv = Number(o.iv) || 0;
    const oi = Number(o.open_interest) || 0;
    if (!(t > 0) || t * 365 > MAX_DAYS || !(iv > 0.01) || iv > 5 || !(oi > 0)) continue;
    contracts.push({ k: p.k, t, exp: p.exp, call: p.call, oi: oi * 100, iv, fwd: price });
  }
  if (!contracts.length) { const e = new Error("not listed"); (e as any).miss = true; throw e; }
  return { venue: "Cboe", ticker, contracts, price, asof, fetched: now };
}

function ttl(chain: Chain | null, venue: Venue) {
  if (venue === "Deribit") return DERIBIT_TTL;
  return usOptionsOpen(Date.now()) ? CBOE_TTL_OPEN : CBOE_TTL_CLOSED;
}

/** age the times in a held chain so years-to-expiry stay right between fetches */
function aged(chain: Chain): Chain {
  const dt = (Date.now() - chain.fetched) / (365 * 864e5);
  if (dt < 1 / (365 * 24)) return chain;
  return { ...chain, contracts: chain.contracts.map((c) => ({ ...c, t: c.t - dt })).filter((c) => c.t > 0), fetched: Date.now() };
}

async function ready() {
  if (ROLE === "worker") {
    await ensureLiveMarkets().catch(() => undefined);
    return null;
  }
  const hub = live();
  if (!hub.ready) await hub.refreshMarkets().catch(() => undefined);
  return hub;
}

export async function chainFor(symbol: string, wait = true): Promise<{ chain: Chain | null; stale: boolean; error: string | null; route: Route | null }> {
  await ready();
  const route = routeFor(symbol);
  if (!route) return { chain: null, stale: false, error: "no listed options", route: null };
  const key = route.venue + ":" + (route.prefix || route.ticker);
  const slot = slots.get(key) || { chain: null, error: null, at: 0, retryAt: 0, pending: null, miss: false };
  slots.set(key, slot);
  const now = Date.now();
  if (slot.miss && now - slot.at < MISS_TTL) return { chain: null, stale: false, error: "no listed options", route };
  const fresh = slot.chain && now - slot.at < ttl(slot.chain, route.venue);
  if (!fresh && !slot.pending && now >= slot.retryAt) {
    slot.pending = (route.venue === "Deribit" ? loadDeribit(route) : loadCboe(route.ticker!))
      .then((chain) => { slot.chain = chain; slot.error = null; slot.miss = false; slot.at = Date.now(); return chain; })
      .catch((e) => {
        slot.error = e instanceof Error ? e.message : String(e);
        if ((e as any)?.miss && !slot.chain) { slot.miss = true; slot.at = Date.now(); }
        slot.retryAt = Date.now() + 20_000; // back off, keep serving the last good chain
        return slot.chain;
      })
      .finally(() => { slot.pending = null; });
  }
  if (!slot.chain && slot.pending && wait) await slot.pending;
  const chain = slot.chain ? aged(slot.chain) : null;
  if (slot.chain && chain) slot.chain = chain;
  return { chain, stale: !!chain && !fresh, error: slot.miss ? "no listed options" : slot.error, route };
}

export interface OptionsSnapshot {
  symbol: string;
  venue: Venue;
  ticker: string;
  proxy: boolean;
  /** factor applied to venue prices to express them in the perp's price */
  ratio: number;
  /** venue underlying price (scaled) */
  underlying: number;
  perp: number | null;
  asof: number;
  delayed: boolean;
  session: "open" | "closed" | "24/7";
  stale: boolean;
  scope: string | null;
  levels: Levels;
  /** suggested ms until the next poll */
  next: number;
}

const memo = shared("optionMemo", () => new Map<string, { at: number; snap: OptionsSnapshot }>());

/** price of the perp when the venue last traded, so an ETF chain maps onto the perp without the weekend move */
async function ratioFor(symbol: string, chain: Chain): Promise<number> {
  const rows = await ensureLiveMarkets();
  const mark = rows.find((r) => r.symbol === symbol)?.mark ?? null;
  let ref = mark;
  try {
    const bars: { time: number; close: number }[] = ROLE === "worker"
      ? await fetch(WEB_URL + "/api/live/candles?rows=1&symbol=" + encodeURIComponent(symbol) + "&interval=3600", { cache: "no-store", signal: AbortSignal.timeout(3000) })
          .then((r) => (r.ok ? r.json() : null))
          .then((j: { candles?: { time: number; close: number }[] } | null) => (Array.isArray(j?.candles) ? j.candles : []))
      : await live().candles(symbol, 3600, true, false);
    const at = Math.floor(chain.asof / 1000);
    let pick: number | null = null;
    for (const b of bars) if (b.time <= at) pick = b.close;
    if (pick && pick > 0) ref = pick;
  } catch { /* fall back to the live mark */ }
  if (!ref || !(ref > 0)) return 1;
  return ref / chain.price;
}

export async function snapshot(symbol: string, scope: string | null = null): Promise<OptionsSnapshot | { error: string; symbol: string; temporary?: boolean }> {
  const s = symbol.toUpperCase();
  const { chain, stale, error, route } = await chainFor(s);
  if (!chain || !route) {
    const unlisted = !error || error === "no listed options";
    return { error: unlisted ? "no listed options" : "options unavailable", symbol: s, temporary: !unlisted };
  }
  // only an expiry the chain actually lists; anything else would just fill the memo
  if (scope && !chain.contracts.some((c) => c.exp === scope)) scope = null;
  const key = s + ":" + (scope || "") + ":" + chain.fetched;
  const hit = memo.get(key);
  const perp = (await ensureLiveMarkets()).find((r) => r.symbol === s)?.mark ?? null;
  const session: OptionsSnapshot["session"] = chain.venue === "Deribit" ? "24/7" : usOptionsOpen(Date.now()) ? "open" : "closed";
  const next = chain.venue === "Deribit" ? 30_000 : session === "open" ? 60_000 : 300_000;
  if (hit) return { ...hit.snap, perp, stale, next };
  let ratio = 1;
  if (route.proxy) ratio = await ratioFor(s, chain);
  else if (perp && Math.abs(chain.price / perp - 1) > MISMATCH) return { error: "no listed options", symbol: s };
  const raw = analyse(chain.contracts, chain.price, { maxDays: 90, scope });
  const levels = scaleLevels(raw, ratio);
  const snap: OptionsSnapshot = {
    symbol: s, venue: chain.venue, ticker: chain.ticker, proxy: !!route.proxy, ratio, underlying: chain.price * ratio, perp,
    asof: chain.asof, delayed: chain.venue === "Cboe", session, stale, scope: levels.major && scope ? scope : null, levels, next,
  };
  for (const k of memo.keys()) if (k.startsWith(s + ":" + (scope || "") + ":")) memo.delete(k);
  memo.set(key, { at: Date.now(), snap });
  if (memo.size > 400) memo.delete(memo.keys().next().value as string);
  return snap;
}

/** Symbols the board shows: every crypto with Deribit options, commodity proxies, and the busiest stocks. */
export function boardSymbols(): string[] {
  const rows = liveMarkets();
  const bySym = new Map(rows.map((r) => [r.symbol, r]));
  const listed = new Set(rows.map((r) => r.symbol));
  const crypto = Object.keys(DERIBIT).filter((s) => listed.has(s));
  const commodities = Object.keys(PROXY).filter((s) => listed.has(s) && bySym.get(s)?.category === "Commodities");
  const stocks = rows.filter((r) => r.category === "Stocks" && /^[A-Z]{1,5}$/.test(r.symbol)).slice(0, 10).map((r) => r.symbol);
  if (listed.has("SPY") && !stocks.includes("SPY")) stocks.push("SPY");
  if (listed.has("QQQ") && !stocks.includes("QQQ")) stocks.push("QQQ");
  return [...crypto, ...stocks, ...commodities];
}

export interface BoardRow {
  symbol: string; name: string; category: string; venue: Venue; ticker: string; proxy: boolean; perp: number | null;
  callWall: number | null; putWall: number | null; flip: number | null; spot: number; atmIv: number; move: number; major: string | null;
  rr25: number | null; pcOi: number | null; maxPain: number | null; oiUsd: number; netGex: number; asof: number; delayed: boolean;
}

/** Board rows from what is ready; anything missing starts loading (three at a time) for the next poll. */
export async function board(): Promise<{ rows: BoardRow[]; loading: string[] }> {
  const marketRows = await ensureLiveMarkets();
  const bySym = new Map(marketRows.map((r) => [r.symbol, r]));
  const symbols = boardSymbols();
  const rows: BoardRow[] = [];
  const loading: string[] = [];
  const queue: string[] = [];
  const ready: string[] = [];
  for (const s of symbols) {
    const r = routeFor(s);
    if (!r) continue;
    const key = r.venue + ":" + (r.prefix || r.ticker);
    const slot = slots.get(key);
    if (slot?.miss) continue;
    if (!slot?.chain) { loading.push(s); queue.push(s); continue; }
    ready.push(s);
  }
  // analysed in parallel; each is memoised per chain fetch, so this is only work after a refresh
  const snaps = await Promise.all(ready.map((s) => snapshot(s).catch(() => null)));
  for (let i = 0; i < ready.length; i++) {
    const s = ready[i];
    const snap = snaps[i];
    if (!snap || "error" in snap) continue;
    const m = bySym.get(s);
    const l = snap.levels;
    rows.push({
      symbol: s, name: m?.name || s, category: m?.category || "", venue: snap.venue, ticker: snap.ticker, proxy: snap.proxy, perp: snap.perp,
      callWall: l.callWall, putWall: l.putWall, flip: l.flip, spot: l.spot, atmIv: l.atmIv, move: l.move, major: l.major,
      rr25: l.rr25, pcOi: l.pcOi, maxPain: l.maxPain, oiUsd: l.oiUsd, netGex: l.netGex, asof: snap.asof, delayed: snap.delayed,
    });
    if (snap.stale) queue.push(s);
  }
  void warm(queue);
  return { rows, loading };
}

let warming = false;
async function warm(list: string[]) {
  if (warming || !list.length) return;
  warming = true;
  try {
    const todo = [...list];
    // load the chain, then analyse it, so the next board poll is a memo hit
    const worker = async () => { for (let s = todo.shift(); s; s = todo.shift()) { await chainFor(s, true).catch(() => undefined); await snapshot(s).catch(() => undefined); } };
    await Promise.all([worker(), worker(), worker()]);
  } finally { warming = false; }
}

/** One plain-English summary for Scout, numbers only from the snapshot. */
export function describe(snap: OptionsSnapshot, dp: number): string {
  const l = snap.levels;
  const f = (n: number | null) => {
    if (n == null) return "n/a";
    const whole = Math.abs(n - Math.round(n)) < 1e-6 && Math.abs(n) >= 10;
    const d = whole || Math.abs(n) >= 1000 ? 0 : Math.min(dp, 4);
    return n.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
  };
  const exp = l.major ? new Date(l.major + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "the nearest expiry";
  const ref = snap.perp ?? l.spot;
  const side = l.flip == null ? "" : ref >= l.flip
    ? `Price ${f(ref)} is above the gamma flip at ${f(l.flip)}, where dealer hedging tends to damp moves.`
    : `Price ${f(ref)} is below the gamma flip at ${f(l.flip)}, where dealer hedging tends to extend moves.`;
  const src = snap.venue === "Deribit" ? "Deribit" : snap.proxy ? `${snap.ticker} options on Cboe, scaled to ${snap.symbol}` : "Cboe, last close";
  return [
    side,
    `Call wall ${f(l.callWall)}, put wall ${f(l.putWall)}.`,
    `${exp} options price a ±${f(l.move)} move (${(l.move / l.spot * 100).toFixed(1)}%); max pain ${f(l.maxPain)}.`,
    `Source: ${src}.`,
  ].filter(Boolean).join(" ");
}

// BTC, ETH and SOL options are read most and change fastest: kept fresh in the background, so the first trader to
// open them after a quiet spell does not get a minutes-old snapshot (found by the information audit, 2026-11-16).
const warmKeeper = shared("optionsWarmKeeper", () => ({ timer: null as NodeJS.Timeout | null }));
if (ROLE !== "worker" && !warmKeeper.timer && process.env.NEXT_PHASE !== "phase-production-build") {
  warmKeeper.timer = setInterval(() => { for (const s of ["BTC", "ETH", "SOL"]) void chainFor(s, false).catch(() => undefined); }, 45_000);
  warmKeeper.timer.unref?.();
}
