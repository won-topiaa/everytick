import "server-only";
import fs from "node:fs";
import { largeThreshold } from "../../asset/model/largetrades";
import path from "node:path";
import { ensureLiveMarkets, liveMarkets } from "./marketlist";
import { traderFromChain } from "./traderchain";
import { ANY_TX_VERSION, rpc } from "../../../lib/server/rpc";
import { ROLE, WORKER_URL } from "../../../lib/server/role";
import { shared } from "../../../lib/server/shared";
import { liquidationEstimate, maintenanceFraction } from "../model/liq";
import { isSaneWhalePos, sanitizeWhale } from "../model/whales";
import { decodeTrader } from "@ellipsis-labs/rise";
import { getMultiple, getProgramAccounts } from "../../../lib/server/rpc";
import bs58 from "bs58";

/**
 * Whales: who holds the big positions and who just traded big.
 *
 * Phoenix's public fill feed carries a transaction signature but no trader, and its trader endpoint
 * answers for any authority we ask about. So: large fills → their transaction's signer → that
 * trader's positions; plus a slow scan of the program's recent transactions to find active accounts.
 * Every known account is re-read on a cycle and ranked by open notional. Nothing here is private:
 * it is all on chain and on Phoenix's public API; addresses are shown shortened.
 */

/**
 * A large fill is one at least ten times the market's usual fill (the same rule the charts and the Large trades
 * panel use: features/asset/model/largetrades.ts). Read per market from the fills just fetched. WHALE_TRADE_USD is
 * what "large" is taken to be for a market whose fills have not been read yet.
 */
export const WHALE_TRADE_USD = Number(process.env.WHALE_TRADE_USD || 10_000);
export const WHALE_POSITION_USD = Number(process.env.WHALE_POSITION_USD || 25_000);
/** the perps program (trader accounts live here) and the collateral program (what most fills are signed through) */
const PHOENIX = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";
const PROGRAM = process.env.PHOENIX_PROGRAM_ID || "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy";
const TRADER_DISC = [[41, 97, 73, 105, 110, 214, 112, 9], [168, 20, 19, 150, 177, 155, 246, 96]];
const AUTHORITY_OFFSET = 56;
const API = () => (process.env.DATA_API_URL || "https://perp-api.phoenix.trade").replace(/\/$/, "");
const FILE = path.join(process.env.DATA_DIR || path.join(process.cwd(), "data"), "whales.json");
const MAX_TRACKED = Number(process.env.WHALE_MAX_TRACKED || 120);
/** On-chain scan: every trader account's authority and collateral come back in one call, so the whole exchange is in view. */
const SCAN_SEC = Number(process.env.WHALE_SCAN_SEC || 120);
const SCAN_MIN_COLLATERAL_USD = Number(process.env.WHALE_SCAN_MIN_COLLATERAL_USD || 300);
const SCAN_MAX_ACCOUNTS = Number(process.env.WHALE_SCAN_MAX_ACCOUNTS || 1200);
/**
 * The accounts under that: too small to hold a whale's position, but they are the ones at high leverage and so the
 * ones nearest their liquidation. Measured 18 Nov 2026: 71,308 trader accounts; 868 hold $300 or more (99.0% of all
 * collateral), 2,683 hold $25 or more (99.9%). They are read every five minutes for the liquidation map only.
 */
const SMALL_MIN_COLLATERAL_USD = Number(process.env.WHALE_SMALL_MIN_COLLATERAL_USD || 25);
const SMALL_MAX_ACCOUNTS = Number(process.env.WHALE_SMALL_MAX_ACCOUNTS || 4000);
const SMALL_SEC = Number(process.env.WHALE_SMALL_SEC || 300);
const QUOTE_LOTS_PER_USD = 1e6;

export interface WhalePosition {
  symbol: string; side: "long" | "short"; size: number; notional: number; entry: number; mark: number | null;
  pnl: number | null; liq: number | null; sub: number; isolated: boolean;
}
export interface Whale {
  authority: string; short: string; collateral: number; positions: WhalePosition[]; notional: number; pnl: number;
  /** when a spline maker's positions were last read from the API (its chain account lags) */
  apiAt?: number;
  firstSeen: number; lastSeen: number; lastTrade: number; misses: number; source: "fill" | "scan";
}
export interface WhalePrint {
  id: string; time: number; symbol: string; side: "buy" | "sell"; price: number; base: number; usd: number;
  trader: string | null; short: string | null; sig: string;
}

/** an estimate on the wrong side of the mark means the inputs are off; show nothing rather than nonsense */
const sane = (liq: number | null, size: number, ref: number) => (liq == null ? null : size > 0 ? (liq < ref ? liq : null) : (liq > ref ? liq : null));
export interface WhaleEvent {
  id: string; time: number; kind: "open" | "close" | "add" | "reduce" | "flip"; trader: string; short: string; symbol: string;
  side: "long" | "short"; notional: number; delta: number; price: number | null;
}
export interface RatioPoint { time: number; longUsd: number; shortUsd: number }

const shortOf = (a: string) => a.slice(0, 4) + "…" + a.slice(-4);

export class WhaleWatch {
  whales = new Map<string, Whale>();
  prints: WhalePrint[] = [];
  /** what a large fill is, market by market, as of the last read of its fills */
  largeBy = new Map<string, number>();
  events: WhaleEvent[] = [];
  /** per market, one point a minute for a day */
  history = new Map<string, RatioPoint[]>();
  lastPoint = 0;
  warm = false;
  seenPrint = new Set<string>();
  seenSig = new Set<string>();
  signerOf = new Map<string, string | null>();
  started = false;
  updatedAt = 0;
  lastScan = 0;
  txBudget = { at: 0, used: 0 };
  /** trader accounts worth decoding: pubkey → authority, from the last program scan */
  candidates = new Map<string, { authority: string; collateral: number }>();
  /** the smaller accounts (see SMALL_MIN_COLLATERAL_USD): their keys, and what they held at the last read */
  smallKeys: string[] = [];
  small = new Map<string, { collateral: number; positions: WhalePosition[] }>();
  lastSmall = 0;
  /** every trader account the last scan saw, and how many held any collateral */
  accounts = { all: 0, funded: 0 };
  lastChainScan = 0;
  chainOk = false;
  saving = false;

  start() {
    if (this.started || ROLE === "web") return;
    this.started = true;
    this.load();
    const loop = async () => {
      try { await this.pollFills(); } catch { /* next time */ }
      try { if (Date.now() - this.lastChainScan > SCAN_SEC * 1000) { this.lastChainScan = Date.now(); await this.scanChain(); } } catch { this.chainOk = false; }
      if (this.chainOk) {
        try { await this.refreshFromChain(); } catch { /* next time */ }
        try { if (Date.now() - this.lastSmall > SMALL_SEC * 1000) { this.lastSmall = Date.now(); await this.refreshSmall(); } } catch { /* next time */ }
      } else {
        try { if (Date.now() - this.lastScan > 90_000) { this.lastScan = Date.now(); await this.scanProgram(); } } catch { /* next time */ }
        try { await this.refreshPositions(); } catch { /* next time */ }
      }
      this.updatedAt = Date.now();
      this.save();
      setTimeout(loop, 20_000).unref?.();
    };
    setTimeout(loop, 8000).unref?.();
  }

  /** at most N getTransaction calls a minute, shared by fills and the scan */
  txAllowed(n = 1) {
    const now = Date.now();
    if (now - this.txBudget.at > 60_000) this.txBudget = { at: now, used: 0 };
    if (this.txBudget.used + n > Number(process.env.WHALE_TX_PER_MIN || 40)) return false;
    this.txBudget.used += n;
    return true;
  }

  marketsToWatch() {
    const rows = liveMarkets().slice().sort((a, b) => (b.volume || 0) - (a.volume || 0));
    const top = rows.slice(0, 12).map((m) => m.symbol);
    for (const s of ["SOL", "BTC", "ETH"]) if (!top.includes(s) && rows.some((m) => m.symbol === s)) top.push(s);
    return top;
  }

  async pollFills() {
    await ensureLiveMarkets();
    const symbols = this.marketsToWatch();
    const fresh: WhalePrint[] = [];
    for (const symbol of symbols) {
      const r = await fetch(`${API()}/v1/trades/${encodeURIComponent(symbol)}/fills?limit=100`, { cache: "no-store", signal: AbortSignal.timeout(6000) }).catch(() => null);
      if (!r?.ok) continue;
      const body = await r.json().catch(() => null);
      const fills: unknown[] = Array.isArray(body?.data) ? body.data : [];
      const sizeOf = (row: any) => Math.abs(Number(row.quoteQty)) || Math.abs(Number(row.baseQty)) * Number(row.price);
      const large = fills.length >= 20 ? largeThreshold(fills.map(sizeOf).filter((v) => v > 0)) : WHALE_TRADE_USD;
      this.largeBy.set(symbol, large);
      for (const row of fills as any[]) {
        const base = Math.abs(Number(row.baseQty));
        const price = Number(row.price);
        const usd = sizeOf(row);
        if (!(usd >= large) || !(price > 0)) continue;
        const sig = String(row.transactionSignature || "");
        const time = Math.floor(new Date(row.timestamp).getTime() / 1000);
        const id = symbol + "|" + time + "|" + price + "|" + base + "|" + sig.slice(0, 12);
        if (this.seenPrint.has(id)) continue;
        this.seenPrint.add(id);
        fresh.push({ id, time, symbol, side: Number(row.baseQty) < 0 ? "sell" : "buy", price, base, usd, trader: null, short: null, sig });
      }
    }
    if (this.seenPrint.size > 20_000) this.seenPrint = new Set([...this.seenPrint].slice(-10_000));
    // biggest first: those are the ones worth a transaction lookup
    fresh.sort((a, b) => b.usd - a.usd);
    for (const p of fresh) {
      if (p.sig && this.txAllowed(2)) {
        const signer = await this.resolveSigner(p.sig);
        if (signer) { p.trader = signer; p.short = shortOf(signer); this.track(signer, "fill", p.time); }
      }
    }
    this.prints = [...fresh, ...this.prints].sort((a, b) => b.time - a.time).slice(0, 400);
  }

  /**
   * The account behind a transaction. The trader account the transaction touched names its authority
   * (byte 56), which is right even when a one-click session key or a bot wallet signed. Falls back to a
   * signer that has a Phoenix account.
   */
  async resolveSigner(sig: string): Promise<string | null> {
    if (this.signerOf.has(sig)) return this.signerOf.get(sig) || null;
    let found: string | null = null;
    try {
      const tx = await rpc<any>("getTransaction", [sig, { encoding: "json", maxSupportedTransactionVersion: ANY_TX_VERSION, commitment: "confirmed" }], 6000);
      const msg = tx?.transaction?.message;
      const keys: string[] = [...(msg?.accountKeys || []), ...(tx?.meta?.loadedAddresses?.writable || []), ...(tx?.meta?.loadedAddresses?.readonly || [])];
      const signers = keys.slice(0, Number(msg?.header?.numRequiredSignatures || 1));
      const candidates = keys.filter((k) => !signers.includes(k)).slice(0, 60);
      if (candidates.length) {
        const infos = await rpc<any>("getMultipleAccounts", [candidates, { encoding: "base64", dataSlice: { offset: 0, length: AUTHORITY_OFFSET + 32 } }], 6000).catch(() => null);
        const values: any[] = infos?.value || [];
        for (let i = 0; i < values.length && !found; i++) {
          const v = values[i];
          if (!v || v.owner !== PHOENIX) continue;
          const data = Buffer.from(v.data?.[0] || "", "base64");
          if (data.length < AUTHORITY_OFFSET + 32) continue;
          const disc = [...data.subarray(0, 8)];
          if (!TRADER_DISC.some((d) => d.every((b, j) => b === disc[j]))) continue;
          found = bs58.encode(data.subarray(AUTHORITY_OFFSET, AUTHORITY_OFFSET + 32));
        }
      }
      if (!found) {
        for (const sgn of signers) {
          const w = this.whales.get(sgn);
          if ((w && w.misses === 0) || await this.hasAccount(sgn)) { found = sgn; break; }
        }
      }
    } catch { found = null; }
    this.signerOf.set(sig, found);
    if (this.signerOf.size > 5000) this.signerOf = new Map([...this.signerOf].slice(-2500));
    return found;
  }

  async hasAccount(authority: string) {
    const st = await this.state(authority);
    return !!(st?.snapshot?.subaccounts || []).length;
  }

  private apiRestUntil = 0;

  /**
   * A trader's account from chain through our own node; Phoenix's API (rate-limited per host) when that fails, and
   * for spline makers, whose account lags their fills (features/perps/model/traderchain.ts).
   */
  async state(authority: string) {
    const chain = await traderFromChain(authority).catch(() => null);
    if (chain && !chain.splines) return chain;
    if (Date.now() < this.apiRestUntil) return null;
    const r = await fetch(`${API()}/v1/trader/state/${authority}?traderPdaIndex=0`, { cache: "no-store", signal: AbortSignal.timeout(6000) }).catch(() => null);
    if (r?.status === 429) {
      const retry = Number(r.headers.get("retry-after")) || 15;
      this.apiRestUntil = Date.now() + Math.max(5000, Math.min(60_000, retry * 1000));
      return null;
    }
    // a spline maker's account lags its fills: rather nothing (the last reading stands) than a wrong side
    if (!r?.ok) return chain && !chain.splines ? chain : null;
    return r.json().catch(() => (chain && !chain.splines ? chain : null));
  }

  track(authority: string, source: "fill" | "scan", when = Math.floor(Date.now() / 1000)) {
    const w = this.whales.get(authority);
    if (w) { w.lastSeen = Math.max(w.lastSeen, when); if (source === "fill") w.lastTrade = Math.max(w.lastTrade, when); return; }
    this.whales.set(authority, { authority, short: shortOf(authority), collateral: 0, positions: [], notional: 0, pnl: 0, firstSeen: when, lastSeen: when, lastTrade: source === "fill" ? when : 0, misses: 0, source });
  }

  /** recent program transactions → signers with accounts; a slow trickle so RPC stays within budget */
  async scanProgram() {
    const sigs = await rpc<any[]>("getSignaturesForAddress", [PROGRAM, { limit: 60 }], 8000).catch(() => []);
    let looked = 0;
    for (const s of sigs || []) {
      if (s.err || this.seenSig.has(s.signature)) continue;
      this.seenSig.add(s.signature);
      if (looked >= 8 || !this.txAllowed(2)) continue;
      looked += 1;
      const signer = await this.resolveSigner(s.signature);
      if (signer) this.track(signer, "scan", Number(s.blockTime) || Math.floor(Date.now() / 1000));
    }
    if (this.seenSig.size > 5000) this.seenSig = new Set([...this.seenSig].slice(-2500));
  }

  /**
   * Every trader account on Phoenix, sliced to authority + quote collateral (40 bytes each). Accounts with
   * enough collateral to carry a whale-sized position become candidates; the rest are ignored until the next scan.
   */
  async scanChain() {
    const found = new Map<string, { authority: string; collateral: number }>();
    const under: [string, number][] = [];
    let all = 0, funded = 0;
    for (const disc of TRADER_DISC) {
      const rows = await getProgramAccounts(PHOENIX, [{ memcmp: { offset: 0, bytes: bs58.encode(Buffer.from(disc)) } }], { offset: AUTHORITY_OFFSET, length: 40 });
      for (let i = 0; i < rows.length; i++) {
        if ((i & 2047) === 2047) await new Promise<void>((resolve) => setImmediate(resolve));
        const r = rows[i];
        if (r.data.length < 40) continue;
        const collateral = Number(r.data.readBigInt64LE(32)) / QUOTE_LOTS_PER_USD;
        all += 1; if (collateral > 0) funded += 1;
        if (collateral < SCAN_MIN_COLLATERAL_USD) { if (collateral >= SMALL_MIN_COLLATERAL_USD) under.push([r.pubkey, collateral]); continue; }
        found.set(r.pubkey, { authority: bs58.encode(r.data.subarray(0, 32)), collateral });
      }
    }
    // the fill-attributed accounts stay in view even when their collateral sits below the cut
    const ranked = [...found.entries()].sort((a, b) => b[1].collateral - a[1].collateral);
    const keep = ranked.slice(0, SCAN_MAX_ACCOUNTS);
    for (const [k, v] of ranked.slice(SCAN_MAX_ACCOUNTS)) under.push([k, v.collateral]);
    this.smallKeys = under.sort((a, b) => b[1] - a[1]).slice(0, SMALL_MAX_ACCOUNTS).map(([k]) => k);
    this.accounts = { all, funded };
    this.candidates = new Map(keep);
    this.chainOk = this.candidates.size > 0;
  }

  /** Trader accounts by key, decoded: each authority's collateral and positions; `viaApi`: spline makers, whose account lags. */
  async decode(keys: string[]) {
    const markets = await ensureLiveMarkets();
    const byAsset = new Map(markets.map((m) => [m.assetId, m]));
    const { data } = await getMultiple(keys);
    const perAuthority = new Map<string, { collateral: number; positions: WhalePosition[] }>();
    const viaApi = new Set<string>();
    for (let i = 0; i < keys.length; i++) {
      if ((i & 63) === 63) await new Promise<void>((r) => setImmediate(r));
      const buf = data[i];
      if (!buf) continue;
      let tr: ReturnType<typeof decodeTrader>;
      try { tr = decodeTrader(new Uint8Array(buf)); } catch { continue; }
      const authority = String(tr.authority);
      // a spline maker's fills settle into its account later: its positions are read from the API below
      if (Number((tr as { numMarketsWithSplines?: number }).numMarketsWithSplines) > 0) { viaApi.add(authority); continue; }
      const sub = Number(tr.traderSubaccountIndex) || 0;
      const subUsd = Number(tr.state?.quoteLotCollateral ?? 0) / QUOTE_LOTS_PER_USD;
      const rows: { p: { symbol: string }; m: (typeof markets)[number]; size: number; entry: number; mark: number | null; maintenance: number }[] = [];
      for (const e of (tr.positions?.entries || []) as { key: unknown; value: { baseLotPosition: unknown; virtualQuoteLotPosition: unknown } }[]) {
        const m = byAsset.get(Number(e.key));
        if (!m || !Number.isInteger(m.baseLotsDecimals) || m.mark == null || !(m.mark > 0)) continue;
        const lots = Number(e.value.baseLotPosition);
        if (!lots) continue;
        const size = lots / Math.pow(10, m.baseLotsDecimals);
        const quote = Number(e.value.virtualQuoteLotPosition) / QUOTE_LOTS_PER_USD;
        const entry = Math.abs(quote) / Math.abs(size);
        if (!Number.isFinite(entry) || !(entry > 0)) continue;
        rows.push({ p: { symbol: m.symbol }, m, size, entry, mark: m.mark, maintenance: maintenanceFraction(m) });
      }
      const acc = perAuthority.get(authority) || { collateral: 0, positions: [] };
      acc.collateral += subUsd;
      for (const r of rows) {
        const notional = Math.abs(r.size) * (r.mark ?? r.entry);
        const pos: WhalePosition = {
          symbol: r.p.symbol, side: r.size > 0 ? "long" : "short", size: r.size, notional, entry: r.entry, mark: r.mark,
          pnl: r.mark != null ? (r.mark - r.entry) * r.size : null,
          liq: sane(liquidationEstimate(r, subUsd, rows.filter((o) => o !== r)), r.size, r.mark ?? r.entry),
          sub, isolated: sub !== 0,
        };
        if (isSaneWhalePos(pos, subUsd > 0 ? subUsd : acc.collateral, r.m.maxLeverage)) acc.positions.push(pos);
      }
      perAuthority.set(authority, acc);
    }
    return { perAuthority, viaApi };
  }

  /** The smaller accounts, for the liquidation map: kept apart from the whales (no events, nothing on the leaderboard). */
  async refreshSmall() {
    if (!this.smallKeys.length) { this.small = new Map(); return; }
    const { perAuthority } = await this.decode(this.smallKeys);
    this.small = new Map([...perAuthority].filter(([, a]) => a.positions.length));
  }

  /** Decode the candidate accounts straight from chain: positions, entry, collateral; no API rate limit involved. */
  async refreshFromChain() {
    const keys = [...this.candidates.keys()];
    if (!keys.length) return;
    const { perAuthority, viaApi } = await this.decode(keys);
    const now = Math.floor(Date.now() / 1000);
    for (const [authority, acc] of perAuthority) {
      let w = this.whales.get(authority);
      if (!w) { this.track(authority, "scan", now); w = this.whales.get(authority)!; }
      if (this.warm) this.diff(w, acc.positions);
      w.misses = 0;
      w.lastSeen = now;
      w.collateral = acc.collateral;
      w.positions = acc.positions.sort((a, b) => b.notional - a.notional);
      w.notional = acc.positions.reduce((a, p) => a + p.notional, 0);
      w.pnl = acc.positions.reduce((a, p) => a + (p.pnl || 0), 0);
    }
    if (viaApi.size) {
      for (const a of viaApi) if (!this.whales.has(a)) this.track(a, "scan", now);
      await this.refreshPositions([...viaApi].map((a) => this.whales.get(a)!).filter(Boolean)).catch(() => undefined);
    }
    // an account that left the candidate set has no whale-sized collateral any more
    for (const w of this.whales.values()) if (!perAuthority.has(w.authority) && !viaApi.has(w.authority) && w.source === "scan") { w.positions = []; w.notional = 0; }
    this.warm = true;
    this.recordRatios();
    if (this.whales.size > SCAN_MAX_ACCOUNTS + 200) {
      for (const [k, w] of [...this.whales.entries()].sort((a, b) => a[1].notional - b[1].notional)) { if (this.whales.size <= SCAN_MAX_ACCOUNTS) break; if (!w.notional) this.whales.delete(k); }
    }
  }

  /** Positions by account (`only`: just these, from the chain pass; otherwise the largest, when the chain scan is down). */
  async refreshPositions(only?: Whale[]) {
    const markets = new Map((await ensureLiveMarkets()).map((m) => [m.symbol, m]));
    // Never decode basePositionLots against an empty market map (prevents baseLotsDecimals=0 10,000x inflation).
    if (!markets.size) return;
    const order = only ?? [...this.whales.values()]
      .filter((w) => w.misses < 3)
      .sort((a, b) => (b.notional - a.notional) || (b.lastSeen - a.lastSeen))
      .slice(0, MAX_TRACKED);
    let i = 0;
    const worker = async () => {
      while (i < order.length) {
        const w = order[i++];
        const st = await this.state(w.authority);
        // a spline maker never read from the API yet shows nothing rather than the account's lagging positions
        if (!st) { if (only && !w.apiAt) { w.positions = []; w.notional = 0; w.pnl = 0; } continue; }
        if (only) w.apiAt = Date.now();
        const subs: any[] = st.snapshot?.subaccounts || [];
        if (!subs.length) { w.misses += 1; w.positions = []; w.notional = 0; continue; }
        w.misses = 0;
        const positions: WhalePosition[] = [];
        let collateral = 0;
        for (const sub of subs) {
          const index = Number(sub.subaccountIndex) || 0;
          const subUsd = (Number(sub.collateral) || 0) / 1e6;
          collateral += subUsd;
          const rows = (sub.positions || []).map((p: any) => {
            const m = markets.get(p.symbol);
            if (!m || !Number.isInteger(m.baseLotsDecimals) || m.mark == null || !(m.mark > 0)) return null;
            const size = Number(p.basePositionLots) / Math.pow(10, m.baseLotsDecimals);
            const entry = Number(p.entryPriceUsd);
            if (!size || !Number.isFinite(size) || !Number.isFinite(entry) || !(entry > 0)) return null;
            return { p, m, size, entry, mark: m.mark, maintenance: maintenanceFraction(m) };
          }).filter((r: any): r is NonNullable<typeof r> => r != null);
          for (const r of rows) {
            const notional = Math.abs(r.size) * (r.mark ?? r.entry);
            const pos: WhalePosition = {
              symbol: r.p.symbol, side: r.size > 0 ? "long" : "short", size: r.size, notional, entry: r.entry, mark: r.mark,
              pnl: r.mark != null ? (r.mark - r.entry) * r.size : null,
              liq: sane(liquidationEstimate(r, subUsd, rows.filter((o: any) => o !== r)), r.size, r.mark ?? r.entry),
              sub: index, isolated: index !== 0,
            };
            if (isSaneWhalePos(pos, subUsd > 0 ? subUsd : collateral, r.m.maxLeverage)) positions.push(pos);
          }
        }
        if (this.warm) this.diff(w, positions);
        w.collateral = collateral;
        w.positions = positions.sort((a, b) => b.notional - a.notional);
        w.notional = positions.reduce((a, p) => a + p.notional, 0);
        w.pnl = positions.reduce((a, p) => a + (p.pnl || 0), 0);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (only) return;
    // the first pass after a start only records what is there; changes are reported from the second on
    this.warm = true;
    this.recordRatios();
    // forget accounts that never showed a position and have been quiet for a day
    const cutoff = Math.floor(Date.now() / 1000) - 86_400;
    for (const [k, w] of this.whales) if ((w.misses >= 3 || (!w.notional && w.lastSeen < cutoff)) && this.whales.size > 40) this.whales.delete(k);
  }

  /** what changed for one account since the last read: positions opened, closed, grown, cut or flipped */
  diff(w: Whale, next: WhalePosition[]) {
    const now = Math.floor(Date.now() / 1000);
    const key = (p: WhalePosition) => p.symbol + "#" + p.sub;
    const before = new Map(w.positions.map((p) => [key(p), p]));
    const after = new Map(next.map((p) => [key(p), p]));
    const push = (kind: WhaleEvent["kind"], p: WhalePosition, delta: number) => {
      if (Math.abs(delta) < WHALE_POSITION_USD * 0.2 && kind !== "close" && kind !== "flip") return; // small nudges are noise
      if (Math.max(p.notional, Math.abs(delta)) < WHALE_POSITION_USD) return;
      this.events.unshift({ id: w.authority.slice(0, 8) + ":" + p.symbol + ":" + now + ":" + kind, time: now, kind, trader: w.authority, short: w.short, symbol: p.symbol, side: p.side, notional: p.notional, delta, price: p.mark ?? p.entry });
    };
    for (const [k, p] of after) {
      const was = before.get(k);
      if (!was) { push("open", p, p.notional); continue; }
      if (was.side !== p.side) { push("flip", p, p.notional + was.notional); continue; }
      const d = p.notional - was.notional;
      if (d > 0) push("add", p, d);
      else if (d < 0) push("reduce", p, d);
    }
    for (const [k, was] of before) if (!after.has(k)) push("close", { ...was, notional: 0 }, -was.notional);
    if (this.events.length > 400) this.events.length = 400;
  }

  /** one long/short point per market per minute, kept for a day */
  recordRatios() {
    const now = Math.floor(Date.now() / 1000);
    if (now - this.lastPoint < 55) return;
    this.lastPoint = now;
    const sums = new Map<string, { l: number; s: number }>();
    for (const w of this.whales.values()) {
      if (w.notional < WHALE_POSITION_USD) continue;
      for (const p of w.positions) {
        if (p.notional < WHALE_POSITION_USD) continue;
        const e = sums.get(p.symbol) || { l: 0, s: 0 };
        if (p.side === "long") e.l += p.notional; else e.s += p.notional;
        sums.set(p.symbol, e);
      }
    }
    const cutoff = now - 86_400;
    for (const [sym, e] of sums) {
      const list = this.history.get(sym) || [];
      list.push({ time: now, longUsd: e.l, shortUsd: e.s });
      this.history.set(sym, list.filter((x) => x.time >= cutoff));
    }
    for (const [sym, list] of this.history) if (!sums.has(sym)) { list.push({ time: now, longUsd: 0, shortUsd: 0 }); this.history.set(sym, list.filter((x) => x.time >= cutoff)); }
  }

  /**
   * Every position read, of any size, for the liquidation map (features/perps/server/liqmap.ts): the whales' and the
   * smaller accounts'. `key` names a position through time: account, market, subaccount.
   */
  levels(): { key: string; symbol: string; side: "long" | "short"; notional: number; liq: number | null; trader: string }[] {
    const out: { key: string; symbol: string; side: "long" | "short"; notional: number; liq: number | null; trader: string }[] = [];
    const add = (trader: string, positions: WhalePosition[]) => { for (const p of positions) if (p.notional > 0) out.push({ key: trader + ":" + p.symbol + ":" + p.sub, symbol: p.symbol, side: p.side, notional: p.notional, liq: p.liq, trader }); };
    for (const w of this.whales.values()) add(w.authority, w.positions);
    for (const [authority, a] of this.small) if (!this.whales.get(authority)?.positions.length) add(authority, a.positions);
    return out;
  }

  /** a few sentences for Scout */
  describe(symbol: string | null, dp = 2): string {
    return describeWhaleView(this.view(symbol), dp);
  }

  /** what the terminal shows for one market, plus the overall leaderboard */
  view(symbol: string | null) {
    const all = [...this.whales.values()].map((w) => sanitizeWhale(w)).filter((w) => w.notional >= WHALE_POSITION_USD);
    const positions = all.flatMap((w) => w.positions.filter((p) => (!symbol || p.symbol === symbol) && p.notional >= WHALE_POSITION_USD).map((p) => ({ ...p, trader: w.authority, short: w.short, collateral: w.collateral, lastTrade: w.lastTrade })))
      .sort((a, b) => b.notional - a.notional);
    const longUsd = positions.filter((p) => p.side === "long").reduce((a, p) => a + p.notional, 0);
    const shortUsd = positions.filter((p) => p.side === "short").reduce((a, p) => a + p.notional, 0);
    const prints = this.prints.filter((p) => !symbol || p.symbol === symbol).slice(0, 60);
    const leaders = all.sort((a, b) => b.notional - a.notional).slice(0, 15).map((w) => ({
      trader: w.authority, short: w.short, notional: w.notional, pnl: w.pnl, collateral: w.collateral, lastTrade: w.lastTrade,
      top: w.positions.slice(0, 3).map((p) => ({ symbol: p.symbol, side: p.side, notional: p.notional })),
    }));
    const events = this.events.filter((e) => !symbol || e.symbol === symbol).slice(0, 40);
    const history = symbol ? this.history.get(symbol) || [] : [];
    return { symbol, positions: positions.slice(0, symbol ? 120 : 40), longUsd, shortUsd, prints, leaders, events, allEvents: this.events.slice(0, 20), history, tracked: this.whales.size, scanned: this.candidates.size, chain: this.chainOk, thresholds: { trade: (symbol && this.largeBy.get(symbol)) || WHALE_TRADE_USD, position: WHALE_POSITION_USD }, updated: this.updatedAt };
  }

  load() {
    try {
      const j = JSON.parse(fs.readFileSync(FILE, "utf8"));
      for (const w of j.whales || []) this.whales.set(w.authority, sanitizeWhale({ ...w, misses: 0 }));
      this.prints = (j.prints || []).slice(0, 400);
      for (const p of this.prints) this.seenPrint.add(p.id);
      this.events = (j.events || []).slice(0, 400);
      for (const [k, v] of Object.entries(j.history || {})) this.history.set(k, v as RatioPoint[]);
      // positions loaded from disk are a real baseline, so changes against them are reported right away
      this.warm = (j.whales || []).some((w: Whale) => w.positions?.length);
    } catch { /* first run */ }
  }
  save() {
    if (this.saving) return;
    this.saving = true;
    const payload = JSON.stringify({ whales: [...this.whales.values()], prints: this.prints.slice(0, 200), events: this.events.slice(0, 200), history: Object.fromEntries(this.history) });
    const tmp = FILE + ".tmp";
    void fs.promises.mkdir(path.dirname(FILE), { recursive: true })
      .then(() => fs.promises.writeFile(tmp, payload))
      .then(() => fs.promises.rename(tmp, FILE))
      .catch(() => { /* read-only disk: fine */ })
      .finally(() => { this.saving = false; });
  }
}

export type WhaleView = ReturnType<WhaleWatch["view"]>;

export function describeWhaleView(v: WhaleView, dp = 2): string {
  const usd = (n: number) => (n >= 1e6 ? "$" + (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? "$" + Math.round(n / 1e3) + "k" : "$" + Math.round(n));
  const tradeThr = v.thresholds?.trade || WHALE_TRADE_USD;
  const posThr = v.thresholds?.position || WHALE_POSITION_USD;
  if (!v.positions.length && !v.prints.length) return (v.symbol ? v.symbol : "Phoenix") + ": no whale positions above " + usd(posThr) + " or large trades above " + usd(tradeThr) + " that I can see right now. " + v.tracked + " accounts are being watched; large fills are traced back to their accounts as they happen.";
  const total = v.longUsd + v.shortUsd;
  const lean = total ? Math.round((v.longUsd / total) * 100) : 50;
  const parts: string[] = [];
  parts.push(`${v.symbol || "Across Phoenix"}: whales hold ${usd(v.longUsd)} long against ${usd(v.shortUsd)} short (${lean}% long) in ${v.positions.length} position${v.positions.length === 1 ? "" : "s"} above ${usd(posThr)}.`);
  const top = v.positions.slice(0, 3).map((p) => `${p.short} ${p.side} ${usd(p.notional)} from ${p.entry.toFixed(dp)}${p.pnl != null ? ` (${p.pnl >= 0 ? "+" : "−"}${usd(Math.abs(p.pnl))})` : ""}${p.liq ? `, liquidation near ${p.liq.toFixed(dp)}` : ""}`);
  if (top.length) parts.push("Largest: " + top.join("; ") + ".");
  const recent = v.events.slice(0, 3).map((e) => `${e.short} ${e.kind === "open" ? "opened" : e.kind === "close" ? "closed" : e.kind === "add" ? "added to" : e.kind === "reduce" ? "cut" : "flipped"} a ${e.side} ${usd(Math.abs(e.kind === "close" ? e.delta : e.notional))} ${e.symbol}`);
  if (recent.length) parts.push("Recently: " + recent.join("; ") + ".");
  const prints = v.prints.slice(0, 2).map((p) => `${p.side === "buy" ? "bought" : "sold"} ${usd(p.usd)} at ${p.price.toFixed(dp)}${p.short ? " (" + p.short + ")" : ""}`);
  if (prints.length) parts.push("Latest large prints: " + prints.join("; ") + ".");
  return parts.join(" ");
}

export function whales(): WhaleWatch {
  const w = shared("whaleWatch", () => new WhaleWatch());
  w.start();
  return w;
}

/** Role-safe read of the whale view: `web` fetches over loopback from `worker` without running GPA scans. */
export async function whalesView(symbol: string | null): Promise<WhaleView | null> {
  if (ROLE !== "web") return whales().view(symbol);
  const q = symbol ? "?symbol=" + encodeURIComponent(symbol) : "";
  try {
    const r = await fetch(WORKER_URL + "/api/whales" + q, { cache: "no-store", signal: AbortSignal.timeout(2500) });
    if (!r.ok) return null;
    return (await r.json()) as WhaleView;
  } catch { return null; }
}

export async function whalesDescribe(symbol: string | null, dp = 2): Promise<string> {
  const v = await whalesView(symbol);
  if (!v) return (symbol || "Phoenix") + ": whale data is temporarily unavailable.";
  return describeWhaleView(v, dp);
}
