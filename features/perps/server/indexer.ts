// In-memory indexer: polls markets, fast books, maker slabs and oracle aggregates with getMultipleAccounts, listens to the
// program's logs over the Helius websocket for fills, keeps candles / 24h stats / recent trades / liquidation map / vault
// snapshots, and persists them under DATA_DIR so a restart keeps history. One instance per process (globalThis).
import "server-only";
import fs from "fs";
import path from "path";
import { Buffer } from "buffer";
import WebSocket from "ws";
import { PublicKey } from "@solana/web3.js";
import { ANY_TX_VERSION, getMultiple, getProgramAccounts, rpc, heliusWsUrl, redact } from "../../../lib/server/rpc";
import { DEPLOYMENT, PROGRAM_ID, MarketCfg, decodeMarketFull, MarketState, tickUsdOf, parseFillEvents, decodeVaultAccount,
  decodeUserFull, USER_SIZE, VAULT_VIRTUAL, VDEP_SIZE, TOKEN_VAULT } from "../model/chain";
import { decodeFastBook, fastDepth, decodeUser, decodeMarket, liquidationPrice } from "../model/everytick-sdk";
import logos from "../../../lib/logos.json";

export const INTERVALS = [60, 300, 900, 3600, 14400, 86400] as const;
const KEEP: Record<number, number> = { 60: 1500, 300: 2100, 900: 1400, 3600: 1000, 14400: 600, 86400: 400 };
const POLL_MS = Number(process.env.INDEXER_POLL_MS || 400);
const AGG_MS = Number(process.env.INDEXER_AGG_MS || 2000);
const LIQMAP_MS = Number(process.env.LIQMAP_MS || 30_000);
const VAULT_MS = Number(process.env.VAULT_SNAPSHOT_MS || 60_000);
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
export const LARGE_USD = Number(process.env.LARGE_TRADE_USD || 250);
export const WHALE_USD = Number(process.env.WHALE_TRADE_USD || 1000);

export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number; count?: number }
export interface Trade { sig: string; slot: number; time: number; px: number; qty: number; takerBid: boolean; taker: string; maker: string; usd: number }
export interface Level { px: number; qty: number; n: number }
interface Agg { px: number; conf: number; expo: number; publishTime: number; nSources: number; posts: number }
interface MState {
  cfg: MarketCfg; m?: MarketState; fastRaw?: Buffer; fast?: ReturnType<typeof decodeFastBook>; agg?: Agg;
  candles: { mark: Record<number, Map<number, Candle>>; trade: Record<number, Map<number, Candle>> };
  trades: Trade[]; dirty: boolean;
  book?: { gen: number; bids: Level[]; asks: Level[] };
  liq?: { at: number; entries: { px: number; lots: number; side: "long" | "short" }[] };
}

function newCandles() { const o: Record<number, Map<number, Candle>> = {}; for (const i of INTERVALS) o[i] = new Map(); return o; }
function bump(map: Map<number, Candle>, iv: number, t: number, px: number, vol: number, keep: number) {
  const b = Math.floor(t / iv) * iv; const c = map.get(b);
  if (c) { c.high = Math.max(c.high, px); c.low = Math.min(c.low, px); c.close = px; c.volume += vol; if (vol) c.count = (c.count ?? 0) + 1; }
  else {
    // open at the previous close so a fresh bucket links up with the last one
    let open = px; if (map.size) { const last = [...map.keys()].pop()!; const lc = map.get(last)!; if (last < b) open = lc.close; }
    map.set(b, { time: b, open, high: Math.max(open, px), low: Math.min(open, px), close: px, volume: vol, count: vol ? 1 : 0 });
    if (map.size > keep) { const ks = [...map.keys()].sort((a, z) => a - z); for (const k of ks.slice(0, map.size - keep)) map.delete(k); }
  }
}

class Indexer {
  started = false; ready = false;
  slot = 0; lastPoll = 0; pollErr = ""; wsUp = false; wsLast = 0;
  markets: MState[] = [];
  bySymbol = new Map<string, MState>(); byMarket = new Map<string, MState>(); byFast = new Map<string, MState>();
  slabs = new Map<string, Buffer>(); slabKeys: string[] = [];
  gen = 0; listeners = new Set<() => void>();
  vault: any = null; vaultHist: { t: number; nav: number; shares: number; px: number }[] = [];
  seenSigs = new Set<string>();

  start() {
    if (this.started) return; this.started = true;
    if (!process.env.HELIUS_RPC) { this.pollErr = "HELIUS_RPC not set"; console.error("[indexer] HELIUS_RPC not set; indexer idle"); return; }
    fs.mkdirSync(DATA_DIR, { recursive: true });
    this.init().catch((e) => { this.pollErr = redact(String(e?.message ?? e)); console.error("[indexer] init failed:", this.pollErr); this.started = false; setTimeout(() => this.start(), 5000); });
  }

  private async init() {
    const deps = DEPLOYMENT.markets;
    const { slot, data } = await getMultiple(deps.map((d) => d.market));
    this.slot = slot;
    for (let i = 0; i < deps.length; i++) {
      const d = deps[i], b = data[i]; if (!b) continue;
      const m = decodeMarketFull(b); const tickUsd = tickUsdOf(m);
      const cfg: MarketCfg = {
        symbol: d.symbol, ticker: d.ticker, base: d.base, ref: (logos as Record<string, string>)[d.ticker] ? d.ticker : d.ticker, tab: d.tab, idx: d.idx,
        market: d.market, fast: d.fast, insurance: d.insurance, agg: d.agg, slabs: [], tickUsd,
        dp: Math.max(0, Math.round(-Math.log10(tickUsd))), lotBase: 1e-6 / tickUsd,
        maxLeverage: Math.max(1, Math.floor(10000 / (m.imrBps || 1000))), imrBps: m.imrBps, mmrBps: m.mmrBps, live: true,
      };
      const st: MState = { cfg, m, candles: { mark: newCandles(), trade: newCandles() }, trades: [], dirty: false };
      this.markets.push(st); this.bySymbol.set(cfg.symbol, st); this.byMarket.set(cfg.market, st); this.byFast.set(cfg.fast, st);
    }
    this.load();
    await this.poll(true);
    await this.pollAgg();
    this.ready = true;
    console.log(`[indexer] ${this.markets.length} markets, slot ${this.slot}`);
    const loop = async () => { const t0 = Date.now(); try { await this.poll(false); this.pollErr = ""; } catch (e: any) { this.pollErr = redact(String(e?.message ?? e)); }
      setTimeout(loop, Math.max(50, POLL_MS - (Date.now() - t0))); };
    setTimeout(loop, POLL_MS);
    const aggLoop = async () => { try { await this.pollAgg(); } catch {} setTimeout(aggLoop, AGG_MS); }; setTimeout(aggLoop, AGG_MS);
    setInterval(() => this.save(), 30_000).unref?.();
    this.connectWs();
    this.backfill().catch(() => {});
    const liq = async () => { try { await this.liqMap(); } catch (e: any) { console.error("[indexer] liq map:", redact(String(e?.message ?? e))); } setTimeout(liq, LIQMAP_MS); };
    setTimeout(liq, 2000);
    const vlt = async () => { try { await this.vaultTick(); } catch (e: any) { console.error("[indexer] vault:", redact(String(e?.message ?? e))); } setTimeout(vlt, VAULT_MS); };
    setTimeout(vlt, 1500);
  }

  private async poll(first: boolean) {
    const mk = this.markets.map((s) => s.cfg.market), fk = this.markets.map((s) => s.cfg.fast);
    const { slot, data } = await getMultiple([...mk, ...fk, ...this.slabKeys], "processed");
    if (slot < this.slot) return; // an older snapshot from another RPC node: skip it
    this.slot = slot; this.lastPoll = Date.now();
    const n = this.markets.length; const now = Math.floor(Date.now() / 1000);
    const slabSet = new Set<string>();
    for (let i = 0; i < n; i++) {
      const s = this.markets[i]; const mb = data[i], fb = data[n + i];
      if (mb) {
        s.m = decodeMarketFull(mb);
        const px = s.m.markPx * s.cfg.tickUsd;
        if (px > 0) { for (const iv of INTERVALS) bump(s.candles.mark[iv], iv, now, px, 0, KEEP[iv]); s.dirty = true; }
      }
      if (fb) { s.fastRaw = fb; s.fast = decodeFastBook(fb); s.cfg.slabs = s.fast.makers.map((x) => x.slab.toBase58()); s.cfg.slabs.forEach((k) => slabSet.add(k)); }
    }
    this.slabKeys.forEach((k, j) => { const b = data[2 * n + j]; if (b) this.slabs.set(k, b); });
    const want = [...slabSet].sort();
    if (want.join() !== this.slabKeys.join()) { this.slabKeys = want; if (first) { const r = await getMultiple(want, "processed"); want.forEach((k, j) => { const b = r.data[j]; if (b) this.slabs.set(k, b); }); } }
    this.gen++;
    for (const l of this.listeners) { try { l(); } catch {} }
  }

  private async pollAgg() {
    const { data } = await getMultiple(this.markets.map((s) => s.cfg.agg));
    data.forEach((b, i) => { if (!b || b.length < 133) return;
      this.markets[i].agg = { px: Number(b.readBigInt64LE(73)), conf: Number(b.readBigUInt64LE(81)), expo: b.readInt32LE(89), publishTime: Number(b.readBigInt64LE(93)),
        nSources: Number(b.readBigUInt64LE(117)), posts: Number(b.readBigUInt64LE(125)) }; });
  }

  isStale(s: MState) {
    if (!s.m) return true;
    return s.m.oraclePx === 0 || this.slot > s.m.oracleSlot + s.m.maxStaleSlots || Date.now() / 1000 - s.m.oracleTs > s.m.maxAgeSecs;
  }

  book(sym: string) {
    const s = this.bySymbol.get(sym); if (!s || !s.fast || !s.m) return { bids: [], asks: [] };
    if (s.book && s.book.gen === this.gen) return s.book;
    const lv = fastDepth(s.fast, this.slabs, this.slot, s.m.markPx, s.m.oraclePx);
    const agg = (side: "bid" | "ask") => { const mp = new Map<number, Level>();
      for (const q of lv) if (q.side === side) { const e = mp.get(q.px) ?? { px: q.px, qty: 0, n: 0 }; e.qty += q.qty; e.n++; mp.set(q.px, e); }
      return [...mp.values()].sort((a, b) => (side === "bid" ? b.px - a.px : a.px - b.px)); };
    s.book = { gen: this.gen, bids: agg("bid"), asks: agg("ask") };
    return s.book;
  }

  mktView(s: MState) {
    const m = s.m;
    return m ? { oraclePx: m.oraclePx, markPx: m.markPx, fundingRate: m.fundingRate, fundingIndex: m.fundingIndex, oiLong: m.oiLong, paused: m.paused,
      stale: this.isStale(s), oracleSlot: m.oracleSlot, oracleTs: m.oracleTs, oracleConf: m.oracleConf, imrBps: m.imrBps, mmrBps: m.mmrBps,
      session: m.session, agg: s.agg ? { ...s.agg, account: s.cfg.agg } : null } : null;
  }

  // ---------- fills ----------
  private connectWs() {
    let ws: WebSocket;
    try { ws = new WebSocket(heliusWsUrl()); } catch (e: any) { console.error("[indexer] ws:", redact(String(e?.message))); setTimeout(() => this.connectWs(), 5000); return; }
    let ping: NodeJS.Timeout | undefined;
    ws.on("open", () => {
      this.wsUp = true;
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "logsSubscribe", params: [{ mentions: [PROGRAM_ID.toBase58()] }, { commitment: "confirmed" }] }));
      ping = setInterval(() => { try { ws.ping(); } catch {} }, 20_000);
    });
    ws.on("message", (raw) => {
      this.wsLast = Date.now();
      let j: any; try { j = JSON.parse(raw.toString()); } catch { return; }
      const v = j?.params?.result?.value; if (!v || v.err) return;
      const logs: string[] = v.logs || []; if (!logs.some((l) => l.startsWith("Program data:"))) return;
      this.onLogs(v.signature, j.params.result.context?.slot ?? this.slot, logs, Math.floor(Date.now() / 1000)).catch(() => {});
    });
    const retry = () => { this.wsUp = false; if (ping) clearInterval(ping); setTimeout(() => this.connectWs(), 3000); };
    ws.on("close", retry); ws.on("error", () => { try { ws.close(); } catch {} });
  }

  private async onLogs(sig: string, slot: number, logs: string[], time: number, keys?: string[]) {
    if (this.seenSigs.has(sig)) return;
    const fills = parseFillEvents(logs); if (!fills.length) return;
    this.seenSigs.add(sig); if (this.seenSigs.size > 20000) this.seenSigs = new Set([...this.seenSigs].slice(-10000));
    if (fills.some((f) => f.kind === "fast") && !keys) {
      // the fast fill event does not name the market: read the transaction's accounts for the fast book
      for (let i = 0; i < 6 && !keys; i++) {
        const tx = await rpc<any>("getTransaction", [sig, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: ANY_TX_VERSION }]).catch(() => null);
        if (tx) { keys = [...tx.transaction.message.accountKeys, ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])]; if (tx.blockTime) time = tx.blockTime; }
        else await new Promise((r) => setTimeout(r, 700));
      }
    }
    for (const f of fills) {
      let s: MState | undefined;
      if (f.kind === "batch") s = this.byFast.get(f.fastBook!);
      else if (f.kind === "fast") s = keys?.map((k) => this.byFast.get(k)).find(Boolean);
      else s = keys?.map((k) => this.byMarket.get(k)).find(Boolean);
      if (!s) continue;
      const maker = f.maker ?? (f.makerIdx != null && s.fast?.makers[f.makerIdx] ? s.fast.makers[f.makerIdx].user.toBase58() : "");
      const usd = f.qty * f.px * 1e-6;
      this.addTrade(s, { sig, slot, time, px: f.px, qty: f.qty, takerBid: f.takerBid, taker: f.taker ?? "", maker, usd });
    }
  }
  private addTrade(s: MState, t: Trade) {
    if (s.trades.some((x) => x.sig === t.sig && x.px === t.px && x.qty === t.qty && x.maker === t.maker)) return;
    s.trades.unshift(t); s.trades.sort((a, b) => b.slot - a.slot || b.time - a.time); if (s.trades.length > 500) s.trades.length = 500;
    const px = t.px * s.cfg.tickUsd, lots = t.qty;
    for (const iv of INTERVALS) { bump(s.candles.trade[iv], iv, t.time, px, lots, KEEP[iv]); const c = s.candles.mark[iv].get(Math.floor(t.time / iv) * iv); if (c) c.volume += lots; }
    s.dirty = true;
  }
  /** On a cold start (no saved trades) read recent fills of markets whose fast book has any. */
  private async backfill() {
    for (const s of this.markets) {
      if (s.trades.length || !s.fast || s.fast.fills === 0n) continue;
      const sigs = await rpc<any[]>("getSignaturesForAddress", [s.cfg.fast, { limit: 60, commitment: "confirmed" }]).catch(() => []);
      for (const x of sigs.filter((x) => !x.err)) {
        const tx = await rpc<any>("getTransaction", [x.signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: ANY_TX_VERSION }]).catch(() => null);
        if (!tx?.meta?.logMessages) continue;
        // every account of the transaction: a version 0 one names some only through address tables
        await this.onLogs(x.signature, x.slot, tx.meta.logMessages, tx.blockTime ?? Math.floor(Date.now() / 1000), [...tx.transaction.message.accountKeys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])]);
      }
    }
  }

  // ---------- 24h ----------
  summary() {
    const out: Record<string, any> = {}; const now = Math.floor(Date.now() / 1000);
    for (const s of this.markets) {
      const m = s.m; if (!m) continue;
      const c1 = [...s.candles.mark[300].values()].filter((c) => c.time >= now - 86400).sort((a, b) => a.time - b.time);
      const tr = s.trades.filter((t) => t.time >= now - 86400);
      const last = s.trades[0]; const mark = m.markPx * s.cfg.tickUsd, idx = m.oraclePx * s.cfg.tickUsd;
      const lastPx = last ? last.px * s.cfg.tickUsd : mark;
      const open = c1.length ? c1[0].open : undefined;
      out[s.cfg.symbol] = {
        px: idx, mark, markUnits: m.markPx, oracleUnits: m.oraclePx, conf: m.oracleConf * s.cfg.tickUsd, age: Math.max(0, now - m.oracleTs), sources: s.agg?.nSources ?? 0,
        last: lastPx, lastSrc: last ? "trade" : "mark", lastTime: last ? last.time : m.oracleTs,
        oiLots: m.oiLong, oiUsd: m.oiLong * m.markPx * 1e-6, fundingRaw: m.fundingRate, fundingIndex: m.fundingIndex,
        chg: open != null ? mark - open : null, chgPct: open ? ((mark - open) / open) * 100 : null,
        high: c1.length ? Math.max(...c1.map((c) => c.high)) : mark, low: c1.length ? Math.min(...c1.map((c) => c.low)) : mark,
        since: c1.length ? c1[0].time : now, volUsd: tr.reduce((a, t) => a + t.usd, 0), trades24: tr.length, stale: this.isStale(s), paused: m.paused,
        imrBps: m.imrBps, mmrBps: m.mmrBps,
      };
    }
    return out;
  }

  candles(sym: string, iv: number, series: string) {
    const s = this.bySymbol.get(sym); if (!s) return [];
    const map = series === "trade" ? s.candles.trade[iv] : s.candles.mark[iv];
    return map ? [...map.values()].sort((a, b) => a.time - b.time) : [];
  }

  fillsFor(user: string) {
    const out: (Trade & { symbol: string; role: string })[] = [];
    for (const s of this.markets) for (const t of s.trades) if (t.taker === user || t.maker === user) out.push({ ...t, symbol: s.cfg.symbol, role: t.taker === user ? "taker" : "maker" });
    return out.sort((a, b) => b.time - a.time).slice(0, 200);
  }

  // ---------- liquidation map ----------
  private async liqMap() {
    const users = await getProgramAccounts(PROGRAM_ID.toBase58(), [{ dataSize: USER_SIZE }]);
    const mm = new Map<string, ReturnType<typeof decodeMarket>>();
    for (const s of this.markets) if (s.m) mm.set(s.cfg.market, { markPx: BigInt(s.m.markPx), oraclePx: BigInt(s.m.oraclePx), mmrBps: BigInt(s.m.mmrBps) } as any);
    const per = new Map<string, { px: number; lots: number; side: "long" | "short" }[]>();
    for (let i = 0; i < users.length; i++) {
      if ((i & 1023) === 1023) await new Promise<void>((resolve) => setImmediate(resolve));
      const u = users[i];
      if (u.data.readBigUInt64LE(0) !== 0x5045525055535201n) continue;
      let du: ReturnType<typeof decodeUser>; try { du = decodeUser(u.data); } catch { continue; }
      for (const p of du.positions) {
        if (p.base === 0n) continue;
        const lp = liquidationPrice(du, mm, p.market); if (lp == null) continue;
        const k = p.market.toBase58(); const arr = per.get(k) ?? []; arr.push({ px: lp, lots: Math.abs(Number(p.base)), side: p.base > 0n ? "long" : "short" }); per.set(k, arr);
      }
    }
    const at = Math.floor(Date.now() / 1000);
    for (const s of this.markets) s.liq = { at, entries: per.get(s.cfg.market) ?? [] };
  }

  // ---------- vault ----------
  vaultKey() { return process.env.VAULT_ACCOUNT?.trim() || ""; }
  private async vaultTick() {
    const tv = await getMultiple([TOKEN_VAULT.toBase58()]);
    const tokenVaultBalance = tv.data[0] ? Number(tv.data[0].readBigUInt64LE(64)) : null;
    const vk = this.vaultKey();
    if (!vk) { this.vault = { configured: false, tokenVaultBalance, slot: tv.slot }; return; }
    const r = await getMultiple([vk]); const vb = r.data[0];
    if (!vb || vb.readBigUInt64LE(0) !== 0x5045525056415501n) { this.vault = { configured: true, missing: true, account: vk, tokenVaultBalance, slot: r.slot }; return; }
    const v = decodeVaultAccount(vb);
    const subs = await getMultiple(v.subs);
    let navOff = 0; const positions: any[] = []; const subMarkets = new Set<string>();
    subs.data.forEach((b, i) => {
      if (!b) return; const u = decodeUserFull(b); const active = v.activeSubs.includes(v.subs[i]);
      let eq = u.cash;
      for (const p of u.positions) {
        const s = this.byMarket.get(p.market); const mark = s?.m?.markPx ?? 0; subMarkets.add(p.market);
        if (!(p.flags & 1)) eq += p.base * mark;
        if (p.base) positions.push({ sub: v.subs[i], symbol: s?.cfg.symbol ?? p.market.slice(0, 6), ref: s?.cfg.ticker, base: p.base, lotBase: s?.cfg.lotBase ?? 0,
          entry: p.base ? Math.abs(p.cost / p.base) * (s?.cfg.tickUsd ?? 0) : 0, mark: mark * (s?.cfg.tickUsd ?? 0), upnl: (p.base * mark - p.cost) * 1e-6, dp: s?.cfg.dp ?? 2 });
      }
      if (active) navOff += eq;
    });
    let depositors: number | null = this.vault?.depositors ?? null;
    if (!this.vault?.depAt || Date.now() - this.vault.depAt > 300_000) {
      depositors = (await getProgramAccounts(PROGRAM_ID.toBase58(), [{ dataSize: VDEP_SIZE }, { memcmp: { offset: 8, bytes: vk } }], { offset: 0, length: 0 }).catch(() => [])).length;
    }
    const px = (navOff + VAULT_VIRTUAL) / (v.shares + VAULT_VIRTUAL);
    const t = Math.floor(Date.now() / 1000);
    const last = this.vaultHist[this.vaultHist.length - 1];
    if (!last || t - last.t >= 55) { this.vaultHist.push({ t, nav: navOff, shares: v.shares, px }); if (this.vaultHist.length > 20000) this.vaultHist.shift(); }
    const subTrades: any[] = [];
    for (const s of this.markets) for (const tr of s.trades) if (v.subs.includes(tr.taker) || v.subs.includes(tr.maker))
      subTrades.push({ ...tr, symbol: s.cfg.symbol, ref: s.cfg.ticker, dp: s.cfg.dp, pxUsd: tr.px * s.cfg.tickUsd, side: (v.subs.includes(tr.taker) ? tr.takerBid : !tr.takerBid) ? "buy" : "sell", role: v.subs.includes(tr.taker) ? "taker" : "maker" });
    subTrades.sort((a, b) => b.time - a.time);
    this.vault = { configured: true, account: vk, slot: r.slot, state: v, navOnchain: v.nav, navOffchain: navOff, sharePrice: px, tokenVaultBalance,
      depositors, depAt: depositors === this.vault?.depositors && this.vault?.depAt ? this.vault.depAt : Date.now(), positions, subMarkets: [...subMarkets],
      trades: subTrades.slice(0, 50) };
  }
  vaultView() {
    const h = this.vaultHist; const now = Math.floor(Date.now() / 1000);
    const at = (sec: number) => { const target = now - sec; let best: (typeof h)[number] | undefined; for (const x of h) { if (x.t <= target) best = x; else break; } return best; };
    const cur = h[h.length - 1];
    const ret = (p?: (typeof h)[number]) => (cur && p && p.px ? cur.px / p.px - 1 : null);
    const first = h[0];
    const apyFrom = (p?: (typeof h)[number]) => { if (!cur || !p || cur.t - p.t < 3600) return null; return Math.pow(cur.px / p.px, (365 * 86400) / (cur.t - p.t)) - 1; };
    return { ...(this.vault ?? { configured: !!this.vaultKey() }), ret: { all: ret(first), d1: ret(at(86400)), d7: ret(at(7 * 86400)), d30: ret(at(30 * 86400)) },
      apy: apyFrom(at(7 * 86400) ?? first), hist: h.slice(-500).map((x) => ({ t: x.t, eq: x.nav * 1e-6, px: x.px })), histStart: first?.t ?? null,
      programId: PROGRAM_ID.toBase58(), tokenVault: TOKEN_VAULT.toBase58() };
  }

  // ---------- persistence ----------
  private file(name: string) { return path.join(DATA_DIR, name); }
  private load() {
    try {
      const j = JSON.parse(fs.readFileSync(this.file("trades.json"), "utf8"));
      for (const s of this.markets) { const t = j[s.cfg.symbol]; if (Array.isArray(t)) { s.trades = t; t.forEach((x: Trade) => this.seenSigs.add(x.sig)); } }
    } catch {}
    for (const s of this.markets) {
      try {
        const j = JSON.parse(fs.readFileSync(this.file(`candles-${s.cfg.idx}.json`), "utf8"));
        for (const ser of ["mark", "trade"] as const) for (const iv of INTERVALS) for (const c of j[ser]?.[iv] ?? []) s.candles[ser][iv].set(c.time, c);
      } catch {}
    }
    try { this.vaultHist = JSON.parse(fs.readFileSync(this.file("vault.json"), "utf8")); } catch {}
  }
  private saving = false;
  async save() {
    if (this.saving) return;
    this.saving = true;
    const w = async (name: string, v: unknown) => {
      const p = this.file(name);
      await fs.promises.writeFile(p + ".tmp", JSON.stringify(v));
      await fs.promises.rename(p + ".tmp", p);
    };
    try {
      const tr: Record<string, Trade[]> = {};
      for (const s of this.markets) tr[s.cfg.symbol] = s.trades.slice(0, 500);
      await w("trades.json", tr);
      for (const s of this.markets) {
        if (!s.dirty) continue; s.dirty = false;
        const o: any = { mark: {}, trade: {} };
        for (const ser of ["mark", "trade"] as const) for (const iv of INTERVALS) o[ser][iv] = [...s.candles[ser][iv].values()];
        await w(`candles-${s.cfg.idx}.json`, o);
        await new Promise<void>((r) => setImmediate(r));
      }
      if (this.vaultHist.length) await w("vault.json", this.vaultHist);
    } catch (e: any) { console.error("[indexer] save:", e?.message); }
    finally { this.saving = false; }
  }
}

const g = globalThis as unknown as { __etIndexer?: Indexer };
export function indexer(): Indexer {
  if (!g.__etIndexer) g.__etIndexer = new Indexer();
  const ix = g.__etIndexer; if (!ix.started) ix.start();
  return ix;
}
export function publicMarket(s: { cfg: MarketCfg }) { return s.cfg; }
export const pk = (s: string) => { try { return new PublicKey(s).toBase58(); } catch { return null; } };
