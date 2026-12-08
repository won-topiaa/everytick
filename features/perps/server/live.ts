import "server-only";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { bucket, fold, preferBar, roll, upsert, type Bar, type Print } from "../../charts/server/bars";
import type { ChartFault } from "../../charts/model/charthealth";
import { INTERVALS, api, listed, num, sessionOf, unix, wsUrl, type MarketRow } from "./livemarket";
import { basketBySymbol, composeAllBasketRows, composeBasketBook, composeBasketRow } from "../model/baskets";
import { ChartRefresh } from "../model/chart-refresh";
import { chartMethods } from "./livecharts";
import { careMethods } from "./livecare";
import { venueMethods } from "./livevenue";
import { ROLE } from "../../../lib/server/role";
import { egressFetch } from "../../../lib/server/egress";
/** Levels kept a side. 80 covered about 2% of NEAR's book at its own tick, so any coarser grouping (0.02) drew three
 *  rows and the book looked empty (owner, 17 Nov). Phoenix sends more; the ladder groups them. */
const BOOK_LEVELS = 400;
/** the last market list read from Phoenix, so a start during its 429s still has markets (see boot) */
const MARKETS_FILE = path.join(process.env.DATA_DIR || path.join(process.cwd(), "data"), "phoenix-markets.json");

export { INTERVALS } from "./livemarket";
export type { Category, MarketRow } from "./livemarket";

interface Book { bids: [number, number][]; asks: [number, number][]; mid: number | null }
export interface StreamFrameMeta { type: string; conflateKey?: string; droppable?: boolean; seq?: number }
type Listener = (frame: Uint8Array, meta?: StreamFrameMeta) => void;
interface ReplayEntry { seq: number; type: string; sec?: number; frame: Uint8Array }
interface SymbolReplay { droppedSeq: number; events: ReplayEntry[]; latestBook?: { seq: number; bookSeq: number; frame: Uint8Array } }
const REPLAY_GLOBAL_MAX = 64;
const REPLAY_SYMBOL_MAX = 96;
const streamEncoder = new TextEncoder();

const g = globalThis as unknown as { __etLive?: LiveHub };

/**
 * The live hub: one per server process. It holds every market's row, book, recent trades and bars, keeps them
 * current from the venue's stream, and pushes what changed to whoever is watching.
 *
 * This file is the hub's state and its core: markets and their figures, the socket, what a stream message does,
 * and the pushes. Three groups of its methods live beside it and are attached below:
 *   livecharts.ts  the candles answer and the reference feed
 *   livecare.ts    charts that check and mend themselves
 *   livevenue.ts   the venue's own candles and fills
 * What a market is, and the venue's addresses: livemarket.ts.
 */
export class LiveHub {
  markets = new Map<string, MarketRow>();
  books = new Map<string, Book>();
  bookSeq = new Map<string, number>();
  eventSeq = 0;
  globalReplay: ReplayEntry[] = [];
  globalDroppedSeq = 0;
  symbolReplay = new Map<string, SymbolReplay>();
  /** when the order-book channel last spoke for each market (its book wins over the stats message's coarser copy) */
  fineBookAt = new Map<string, number>();
  trades = new Map<string, Print[]>();
  bars = new Map<string, Map<number, Bar[]>>();
  seen = new Set<string>();
  listeners = new Set<{ symbol: string; interval: number; send: Listener }>();
  tickListeners = new Set<(symbol: string) => void>();
  socket: WebSocket | null = null;
  retry = 1000;
  started = false;
  ready = false;
  error: string | null = null;
  history = new Set<string>();
  historyLoading = new Map<string, Promise<void>>();
  coldFeed = new Map<string, Promise<Bar[] | null>>();
  chartRefresh = new ChartRefresh();
  // Last closed venue history read, independent of websocket activity and carried display bars.
  venueChecked = new Map<string, number>();
  restoredRecords = new WeakSet<object>();
  venueChecking = new Map<string, Promise<void>>();
  venueAttempt = new Map<string, number>();
  venueFailedSince = new Map<string, number>();
  listing: Promise<void> | null = null;
  venueRepairs = { checked: 0, restored: 0, failed: 0 };
  chartRaw = new Map<string, Bar[]>();
  chartLoading = new Map<string, Promise<void>>();
  /** what each live chart was last told, so pushes carry only the bars that changed */
  chartSent = new Map<string, readonly Bar[]>();
  /** market rows as last broadcast, so the 2 s refresh carries only changed fields */
  rowsSent = new Map<string, Record<string, unknown>>();
  chartAt = new Map<string, number>();
  chartFrom = new Map<string, "feed" | "trades" | "mark">();
  chartNote = new Map<string, string>();
  /** deep-history state per chart: the first answer is one page; more pages are pulled behind it until this is done */
  chartOlder = new Map<string, { tries: number; at: number; done: boolean; busy: boolean }>();
  /** history older than the live window, loaded only when someone scrolls back that far */
  chartDeep = new Map<string, { bars: Bar[]; end: boolean; used: number }>();
  chartMiss = new Map<string, number>();
  /** which series of the reference feed each chart's bars are from, and the newest bar it gave (unix seconds) */
  chartSeries = new Map<string, string>();
  chartNewest = new Map<string, number>();
  /** when each chart was last handed to a visitor: those are the charts the audit keeps an eye on */
  chartServed = new Map<string, number>();
  /** charts found wrong and not yet right again (see auditCharts) */
  chartFaults = new Map<string, { symbol: string; sec: number; fault: ChartFault; since: number; repairs: number; repairedAt: number }>();
  audit = { startedAt: 0, at: 0, checked: 0, healed: 0, mended: 0, busy: false, sweep: [] as string[], sweepStarted: 0, sweepDone: 0, swept: 0, sweepFrame: 0 };
  subscribed = new Set<string>();
  statsOn = new Set<string>();
  statsReady: Promise<void> | null = null;
  watched = new Set<string>();
  prints = new Map<string, Print[]>();
  printSeen = new Set<string>();
  applied = new Set<string>();
  connectedOnce = false;
  generation = 0;
  statsNextAt = 0;

  start() {
    if (this.started) return;
    this.started = true;
    if (ROLE === "worker") {
      this.fromDisk();
      return;
    }
    this.boot();
    this.connect();
    setInterval(() => this.refreshCharts(), 2000).unref?.();
    setInterval(() => { if (Date.now() < this.statsNextAt) return; this.refreshStats().then((ok) => { if (ok) this.broadcastMarkets(); }).catch(() => undefined); }, 2000).unref?.();
    // Charts look after themselves: every 20 s the charts in use are checked and mended, and one market after
    // another is opened the way a visitor would, so a chart that would come out wrong is found before one does.
    this.audit.startedAt = Date.now();
    setInterval(() => { this.auditCharts().catch(() => undefined); }, 20_000).unref?.();
    const every = Number(process.env.CHART_SWEEP_MS ?? 5000);
    if (every > 0) setTimeout(() => { setInterval(() => { this.sweepOne().catch(() => undefined); }, Math.max(1000, every)).unref?.(); }, 120_000).unref?.();
  }

  /**
   * The market list at start. Phoenix's API limits each host and answers 429 for minutes at a time; the list used to
   * be asked for once, so a start during a 429 had no markets until a visitor happened to ask (a release on 16 Nov
   * waited 90 s for markets and was rolled back). Now the last list read is kept on disk and used at once, and
   * the API is asked again until it answers: 5 s, then doubling to a minute.
   */
  boot(delay = 5000) {
    if (!this.ready) this.fromDisk();
    this.refreshMarkets().then(() => this.ensureStats()).then(() => this.warm()).catch((e) => {
      this.error = String(e?.message || e);
      setTimeout(() => this.boot(Math.min(60_000, delay * 2)), delay).unref?.();
    });
  }
  fromDisk() {
    try {
      const rows = JSON.parse(fs.readFileSync(MARKETS_FILE, "utf8")) as any[];
      if (Array.isArray(rows) && rows.length) this.applyMarkets(rows);
    } catch { /* no list kept yet */ }
  }

  refreshMarkets() {
    if (this.listing) return this.listing;
    this.listing = this.readMarkets().finally(() => { this.listing = null; });
    return this.listing;
  }

  async readMarkets() {
    const r = await egressFetch(api() + "/v1/view/exchange/markets", { lane: "trade", timeoutMs: 10_000 });
    if (!r.ok) throw new Error("markets " + r.status);
    const rows = (await r.json()) as any[];
    this.applyMarkets(rows);
    if (this.markets.size) {
      const payload = JSON.stringify(rows);
      void fs.promises.mkdir(path.dirname(MARKETS_FILE), { recursive: true })
        .then(() => fs.promises.writeFile(MARKETS_FILE + ".tmp", payload))
        .then(() => fs.promises.rename(MARKETS_FILE + ".tmp", MARKETS_FILE))
        .catch(() => { /* a read-only disk keeps working from the API */ });
    }
  }

  applyMarkets(rows: any[]) {
    const next = new Set<string>();
    for (const raw of rows) {
      const row = listed(raw);
      if (!row) continue;
      next.add(row.symbol);
      const prev = this.markets.get(row.symbol);
      this.markets.set(row.symbol, prev ? { ...row, mark: prev.mark, oracle: prev.oracle, mid: prev.mid, prev: prev.prev, change: prev.change, volume: prev.volume, openInterest: prev.openInterest, funding: prev.funding, session: prev.session || row.session } : row);
    }
    for (const s of [...this.markets.keys()]) if (!next.has(s)) this.markets.delete(s);
    this.ready = this.markets.size > 0;
    this.error = null;
    if (ROLE === "worker") return;
    this.subscribeAll();
    this.broadcastMarkets(true);
    if (this.ready && !this.warmed) { this.warmed = true; setTimeout(() => this.warmCharts().catch(() => undefined), 8000).unref?.(); }
  }

  warmed = false;
  /**
   * After a start, the first person to open each market paid for finding its chart source. This walks the list
   * once, busiest market first and one at a time, so that cost is paid before anyone asks.
   */
  async warmCharts() {
    if (process.env.CHART_WARM === "0") return;
    for (const m of this.list()) {
      if (!this.chartRaw.get(m.symbol + ":60")?.length && !this.history.has(m.symbol + ":60")) await this.candles(m.symbol, 60, false, false).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 350));
    }
  }

  list(): MarketRow[] {
    this.seal();
    return [...this.markets.values(), ...composeAllBasketRows(this.markets)].sort((a, b) => (b.volume || 0) - (a.volume || 0) || a.symbol.localeCompare(b.symbol));
  }

  connect() {
    let ws: WebSocket;
    try { ws = new WebSocket(wsUrl()); } catch (e) { this.error = String(e); this.schedule(); return; }
    this.socket = ws;
    ws.on("open", () => {
      this.retry = 1000;
      const again = this.connectedOnce;
      this.connectedOnce = true;
      this.generation++;
      this.subscribeAll();
      if (again) this.heal().catch(() => undefined);
    });
    ws.on("message", (buf) => { try { this.onMessage(JSON.parse(buf.toString())); } catch { /* ignore malformed */ } });
    ws.on("close", () => { if (this.socket === ws) { this.socket = null; this.schedule(); } });
    ws.on("error", () => { try { ws.close(); } catch { /* closed */ } });
  }

  schedule() {
    const wait = this.retry;
    this.retry = Math.min(this.retry * 2, 15000);
    setTimeout(() => this.connect(), wait);
  }

  send(sub: Record<string, unknown>) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: "subscribe", subscription: sub }));
  }

  subscribeAll() {
    this.send({ channel: "allMids" });
    this.statsOn.clear();
    this.subscribeStats();
    this.subscribed.clear();
    this.syncWatch();
  }

  subscribeStats() {
    for (const symbol of this.markets.keys()) {
      if (this.statsOn.has(symbol)) continue;
      this.statsOn.add(symbol);
      this.send({ channel: "market", symbol });
    }
  }

  ensureStats() {
    if (!this.statsReady) this.statsReady = this.warmStats().catch((err) => { this.statsReady = null; throw err; });
    return this.statsReady;
  }

  async warmStats() {
    if (!this.ready) await this.refreshMarkets();
    const ok = await this.refreshStats(true);
    if (!ok) {
      this.subscribeStats();
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        this.subscribeStats();
        const rows = [...this.markets.values()];
        const filled = rows.filter((r) => (r.mark ?? 0) > 0 && r.volume != null).length;
        if (rows.length && filled >= Math.ceil(rows.length * 0.9)) break;
        await new Promise((res) => setTimeout(res, 50));
      }
    }
    this.seal();
    this.broadcastMarkets(true);
  }

  /**
   * Load the default chart (1m) of the busiest markets before anyone asks, and refresh it every
   * minute, so the first chart a visitor opens comes from memory instead of three upstream calls.
   */
  async warm(count = Number(process.env.WARM_MARKETS || 10)) {
    if (!(count > 0)) return;
    const run = async () => {
      const top = new Set(["SOL", "BTC", "ETH", ...this.list().slice(0, count).map((m) => m.symbol)]);
      const todo = [...top].filter((s) => this.markets.has(s));
      // every timeframe for the three default markets; only 1m for the rest (keeps upstream calls low)
      const worker = async () => { for (let s = todo.shift(); s; s = todo.shift()) await this.candles(s, 60, ["SOL", "BTC", "ETH"].includes(s), false).catch(() => undefined); };
      await Promise.all([worker(), worker()]);
      // the news column of the same markets
      const { symbolNews } = await import("../../asset/server/symbolnews");
      for (const s of [...top].slice(0, 6)) await symbolNews(s).catch(() => undefined);
    };
    await run();
    setInterval(() => { run().catch(() => undefined); }, 60_000).unref?.();
  }

  /** Full list when the set of markets changed (or asked), otherwise only the fields that moved. */
  broadcastMarkets(full = false) {
    const rows = this.list();
    // compared and sent at the precision the screen shows, so invisible jitter is not a change
    const slim = (k: string, v: unknown) => {
      if (typeof v !== "number" || !Number.isFinite(v)) return v;
      if (k === "funding") return +v.toPrecision(4);
      if (k === "change") return +v.toFixed(5);
      if (k === "volume") return Math.round(v);
      // open interest is in the market's own units (17.69 BTC): rounded whole it went out 2% off, and as nothing for a small market
      if (k === "openInterest") return +v.toPrecision(6);
      return v;
    };
    const sameSet = rows.length === this.rowsSent.size && rows.every((r) => this.rowsSent.has(r.symbol));
    const changes: Record<string, unknown>[] = [];
    for (const r of rows) {
      const before = this.rowsSent.get(r.symbol);
      const row = r as unknown as Record<string, unknown>;
      if (!before) { changes.push(row); continue; }
      let diff: Record<string, unknown> | null = null;
      for (const k in row) {
        const v = slim(k, row[k]);
        const was = slim(k, before[k]);
        if (v === was || (typeof v === "object" && v !== null && JSON.stringify(v) === JSON.stringify(was))) continue;
        (diff ||= { symbol: r.symbol })[k] = v;
      }
      if (diff) changes.push(diff);
    }
    this.rowsSent = new Map(rows.map((r) => [r.symbol, { ...(r as unknown as Record<string, unknown>) }]));
    if (full || !sameSet) this.emitAll({ type: "markets", markets: rows });
    else if (changes.length) this.emitAll({ type: "marketsPatch", rows: changes });
  }

  /**
   * Push a chart. A push that adds history on the left is the full list; otherwise only bars whose
   * values changed go out (a client already has the rest from /candles).
   */
  emitBars(symbol: string, sec: number, bars: Bar[], full = false) {
    const key = symbol + ":" + sec;
    if (![...this.listeners].some(l => l.symbol === symbol && l.interval === sec)) {
      this.chartSent.delete(key);
      return;
    }
    const sent = this.chartSent.get(key);
    // present()/cover() publish detached, time-ordered snapshots. Compare their numeric fields directly.
    const changed: Bar[] = [];
    let i = 0, correctedClosedBar = false;
    if (sent && !full) {
      for (const bar of bars) {
        while (i < sent.length && sent[i].time < bar.time) i++;
        const old = sent[i];
        if (!old || old.time !== bar.time) { changed.push(bar); continue; }
        if (old.open === bar.open && old.high === bar.high && old.low === bar.low && old.close === bar.close &&
            old.volume === bar.volume && old.count === bar.count && old.baseVolume === bar.baseVolume) continue;
        changed.push(bar);
        // The client widens a live patch. A revised closed candle can narrow or change its opening price.
        if (bar.time < bars[bars.length - 1].time && (bar.open !== old.open || bar.high < old.high ||
            bar.low > old.low || bar.volume < old.volume)) correctedClosedBar = true;
      }
    }
    this.chartSent.set(key, bars);
    const extended = !!sent?.length && bars.length > 0 && bars[0].time < sent[0].time;
    // `src` says which source these bars are from. A chart holds bars of one source only: a client whose history
    // came from another one must not merge a patch into it (see adoptFeed), and can tell from this.
    const src = this.chartFrom.get(key) || "trades";
    const series = src === "feed" ? this.chartSeries.get(key) : undefined;
    // More than a few changed bars is a correction of what was sent (the feed caught up, or carried bars were
    // mended), not the forming bar moving: the page merges a patch keeping the shown open and widening the range,
    // which is wrong for a corrected bar. It gets the whole series.
    if (full || extended || correctedClosedBar || changed.length > 3) { this.emit(symbol, { type: "bars", symbol, sec, src, candles: bars }); return; }
    if (!sent) {
      // nothing recorded yet: clients loaded history over HTTP, so the recent tail is enough
      const since = (bars[bars.length - 1]?.time ?? 0) - 10 * sec;
      const tail = bars.filter((b) => b.time >= since);
      if (tail.length) this.emit(symbol, { type: "barsPatch", symbol, sec, src, series, bars: tail });
      return;
    }
    if (changed.length) this.emit(symbol, { type: "barsPatch", symbol, sec, src, series, bars: changed });
  }



  /** 24h volume and change come from Phoenix market stats, never from chart candles. */
  async refreshStats(force = false) {
    if (!force && Date.now() < this.statsNextAt) return false;
    try {
      const wsLive = this.socket?.readyState === WebSocket.OPEN && this.statsOn.size > 0;
      const r = await egressFetch(api() + "/v1/markets/stats/latest", { lane: force ? "trade" : "bg", timeoutMs: 8000 });
      if (!r.ok) {
        const retrySec = Number(r.headers.get("retry-after")) || 0;
        this.statsNextAt = Date.now() + (r.status === 429 ? Math.max(10_000, retrySec * 1000) : 5000);
        return false;
      }
      this.statsNextAt = Date.now() + (wsLive ? 10_000 : 2000);
      const body = await r.json();
      const rows = Array.isArray(body?.markets) ? body.markets : [];
      if (!rows.length) return false;
      for (const s of rows) {
        const row = this.markets.get(s.symbol);
        if (!row) continue;
        this.applyTicker(row, {
          mark: num(s.mark_price),
          oracle: num(s.oracle_price),
          prev: num(s.prev_day_mark_price),
          volume: num(s.day_volume_usd),
          openInterest: num(s.open_interest),
          funding: num(s.current_funding_rate),
        });
      }
      return true;
    } catch {
      this.statsNextAt = Date.now() + 5000;
      return false;
    }
  }

  applyTicker(row: MarketRow, t: { mark: number | null; oracle: number | null; prev: number | null; volume: number | null; openInterest: number | null; funding: number | null }) {
    if (t.mark != null) row.mark = t.mark;
    if (t.oracle != null) row.oracle = t.oracle;
    if (t.prev != null) row.prev = t.prev;
    if (t.volume != null) row.volume = t.volume;
    if (t.openInterest != null) row.openInterest = t.openInterest;
    if (t.funding != null) row.funding = t.funding;
    if (row.mark != null && row.prev) row.change = (row.mark - row.prev) / row.prev;
    else if (row.change == null) row.change = 0;
  }

  seal() {
    for (const row of this.markets.values()) {
      if (row.mark == null) row.mark = row.mid ?? row.oracle ?? 0;
      if (row.oracle == null) row.oracle = row.mark ?? 0;
      if (row.prev == null) row.prev = row.mark ?? 0;
      if (row.volume == null) row.volume = 0;
      if (row.openInterest == null) row.openInterest = 0;
      if (row.funding == null) row.funding = 0;
      if (row.change == null) row.change = row.prev ? ((row.mark ?? 0) - row.prev) / row.prev : 0;
    }
  }

  syncWatch() {
    for (const l of this.listeners) this.watchSymbol(l.symbol);
  }

  watchSymbol(symbol: string) {
    if (!symbol || this.subscribed.has(symbol)) return;
    this.subscribed.add(symbol);
    this.send({ channel: "market", symbol });
    this.send({ channel: "trades", symbol });
    this.send({ channel: "orderbook", symbol });
    this.send({ channel: "fundingRate", symbol });
  }

  hydratedAt = new Map<string, number>();
  hydrating = new Map<string, Promise<void>>();
  /** hydrate at most every 10 s per market, skipping when WS already holds live mark + fresh fine-grained book */
  hydrateSoon(symbol: string, urgent = true): Promise<void> {
    const busy = this.hydrating.get(symbol);
    if (busy) return busy;
    const now = Date.now();
    if (now - (this.hydratedAt.get(symbol) || 0) < 10_000) return Promise.resolve();
    const row = this.markets.get(symbol);
    const wsLive = this.socket?.readyState === WebSocket.OPEN;
    if (wsLive && (row?.mark ?? row?.mid ?? 0) > 0 && (!urgent || now - (this.fineBookAt.get(symbol) || 0) < 15_000)) {
      return Promise.resolve();
    }
    const p = this.hydrate(symbol, urgent).catch(() => undefined).finally(() => { this.hydratedAt.set(symbol, Date.now()); this.hydrating.delete(symbol); });
    this.hydrating.set(symbol, p);
    return p;
  }

  async hydrate(symbol: string, urgent = true) {
    if (!symbol) return;
    try {
      const r = await egressFetch(api() + "/v1/view/market/" + encodeURIComponent(symbol), { lane: urgent ? "trade" : "bg", timeoutMs: 8_000 });
      if (!r.ok) return;
      const body = await r.json();
      const m = body?.market;
      const row = this.markets.get(symbol);
      if (!m || !row) return;
      const mark = num(m.markPrice?.price);
      const spot = num(m.spotPrice?.price);
      if (mark != null) row.mark = mark;
      if (spot != null) row.oracle = spot;
      const funding = num(m.currentFundingRatePercentage);
      if (funding != null) row.funding = funding;
      const oi = num(m.openInterest?.ui);
      if (oi != null) row.openInterest = oi;
      const liveSession = sessionOf(m.commodityMetadata?.status);
      if (liveSession) row.session = liveSession;
      const book = m.l2Orderbook;
      // The market-stats message carries its own copy of the book, coarser than the order-book channel's. Both were
      // stored, so the book on screen flipped between the two: rows a dollar apart on SOL, a grouping locked on the
      // coarse one, a book that looked empty (owner, 17 Nov). The stats copy is used only while no order-book
      // message has come for this market in the last 10 s.
      if (book && Array.isArray(book.bids) && Array.isArray(book.asks) && !(Date.now() - (this.fineBookAt.get(symbol) || 0) < 10_000)) {
        const levels = (side: any[]) => side.map((l: any) => [Number(l[0]), Number(l[1])] as [number, number]).filter((l) => l[0] > 0 && l[1] > 0).slice(0, BOOK_LEVELS);
        const bids = levels(book.bids).sort((a, b) => b[0] - a[0]);
        const asks = levels(book.asks).sort((a, b) => a[0] - b[0]);
        const nextBook = { bids, asks, mid: num(book.mid) };
        const bSeq = this.setBook(symbol, nextBook);
        this.emit(symbol, { type: "book", symbol, book: nextBook, bookSeq: bSeq });
      }
      this.emit(symbol, { type: "stats", symbol, market: row });
    } catch { /* the socket fills the same fields */ }
  }

  async heal() {
    const jobs: Promise<void>[] = [];
    for (const [symbol, by] of this.bars) {
      for (const sec of by.keys()) jobs.push(this.refreshTail(symbol, sec));
    }
    await Promise.all(jobs);
    for (const symbol of this.prints.keys()) jobs.push(this.loadPrints(symbol, 2));
    await Promise.all(jobs);
  }

  onTick(fn: (symbol: string) => void): () => void {
    this.tickListeners.add(fn);
    return () => {
      this.tickListeners.delete(fn);
    };
  }

  fireTick(symbol: string) {
    if (!this.tickListeners.size) return;
    for (const fn of this.tickListeners) {
      try {
        fn(symbol);
      } catch {
        /* isolate listener error */
      }
    }
  }

  onMessage(m: any) {
    if (m.channel === "allMids" && m.mids) {
      let changed = false;
      const movedSymbols: string[] = [];
      for (const [symbol, mid] of Object.entries(m.mids as Record<string, number>)) {
        const row = this.markets.get(symbol);
        if (!row || typeof mid !== "number") continue;
        if (row.mid === mid && row.mark != null) continue;
        row.mid = mid;
        if (row.mark == null) row.mark = mid;
        if (row.prev) row.change = ((row.mark ?? mid) - row.prev) / row.prev;
        changed = true;
        if (this.tickListeners.size) movedSymbols.push(symbol);
      }
      if (changed) this.emitAll({ type: "mids", mids: Object.fromEntries([...this.markets].map(([s, r]) => [s, r.mid])) });
      for (const sym of movedSymbols) this.fireTick(sym);
      return;
    }
    if (m.channel === "market" && m.symbol && this.markets.has(m.symbol)) {
      const row = this.markets.get(m.symbol)!;
      const mid = num(m.midPx);
      if (mid != null) row.mid = mid;
      this.applyTicker(row, {
        mark: num(m.markPx),
        oracle: num(m.oraclePx),
        prev: num(m.prevDayPx),
        volume: num(m.dayNtlVlm),
        openInterest: num(m.openInterest),
        funding: num(m.funding),
      });
      this.touchMark(m.symbol);
      this.emit(m.symbol, { type: "stats", symbol: m.symbol, market: row });
      this.fireTick(m.symbol);
      return;
    }
    if (m.channel === "fundingRate" && this.markets.has(m.symbol)) {
      const funding = num(m.funding);
      if (funding == null) return;
      const row = this.markets.get(m.symbol)!;
      row.funding = funding;
      this.emit(m.symbol, { type: "stats", symbol: m.symbol, market: row });
      return;
    }
    if (m.channel === "orderbook" && m.orderbook && this.markets.has(m.symbol)) {
      const bids: [number, number][] = (m.orderbook.bids || []).map((l: number[]) => [Number(l[0]), Number(l[1])] as [number, number]).filter((l: [number, number]) => l[0] > 0 && l[1] > 0);
      const asks: [number, number][] = (m.orderbook.asks || []).map((l: number[]) => [Number(l[0]), Number(l[1])] as [number, number]).filter((l: [number, number]) => l[0] > 0 && l[1] > 0);
      bids.sort((a, b) => b[0] - a[0]);
      asks.sort((a, b) => a[0] - b[0]);
      const book = { bids: bids.slice(0, BOOK_LEVELS), asks: asks.slice(0, BOOK_LEVELS), mid: num(m.orderbook.mid) };
      this.fineBookAt.set(m.symbol, Date.now());
      const bSeq = this.setBook(m.symbol, book);
      this.emit(m.symbol, { type: "book", symbol: m.symbol, book, bookSeq: bSeq });
      this.fireTick(m.symbol);
      return;
    }
    if (m.channel === "trades" && Array.isArray(m.trades) && this.markets.has(m.symbol)) {
      for (const t of m.trades) this.ingest(m.symbol, this.printFromWs(m.symbol, t));
      return;
    }
    if (m.channel === "candle" && m.candle && this.markets.has(m.symbol)) {
      const sec = INTERVALS.find((i) => i.tf === m.timeframe)?.sec;
      if (!sec) return;
      const upstream = this.barFromUpstream(m.candle);
      if (!upstream) return;
      const book = this.bookFor(m.symbol, sec);
      const cur = book.find((b) => b.time === upstream.time);
      const chosen = preferBar(cur, upstream, sec, Math.floor(Date.now() / 1000));
      upsert(book, chosen);
      if (this.chartFrom.get(m.symbol + ":" + sec) !== "feed") this.emit(m.symbol, { type: "bar", symbol: m.symbol, sec, bar: chosen });
    }
  }

  canon(symbol: string, time: number, price: number, base: number, side: string) {
    return symbol + "|" + time + "|" + price.toFixed(8) + "|" + base.toFixed(8) + "|" + side;
  }

  printFromWs(symbol: string, t: any): Print | null {
    const time = unix(t.timestamp);
    const base = Math.abs(num(t.baseAmount) || 0);
    const quote = Math.abs(num(t.quoteAmount) || 0);
    const price = num(t.price) ?? (base > 0 ? quote / base : null);
    if (!symbol || time == null || price == null || price <= 0 || base <= 0) return null;
    const side = String(t.side || "").toLowerCase() === "ask" ? "sell" : "buy";
    return { id: this.canon(symbol, time, price, base, side), time, price, base, quote: quote || price * base, side };
  }

  printFromRest(symbol: string, t: any): Print | null {
    const time = unix(t.timestamp);
    const baseSigned = num(t.baseQty);
    const price = num(t.price);
    if (time == null || baseSigned == null || price == null || price <= 0 || baseSigned === 0) return null;
    const base = Math.abs(baseSigned);
    const quote = Math.abs(num(t.quoteQty) || price * base);
    const side = baseSigned < 0 ? "sell" : "buy";
    return { id: this.canon(symbol, time, price, base, side), time, price, base, quote, side };
  }

  remember(symbol: string, print: Print) {
    if (this.printSeen.has(print.id)) return false;
    this.printSeen.add(print.id);
    if (this.printSeen.size > 80000) this.printSeen = new Set([...this.printSeen].slice(-40000));
    const bag = this.prints.get(symbol) || [];
    bag.push(print);
    if (bag.length > 6000) bag.splice(0, bag.length - 6000);
    this.prints.set(symbol, bag);
    return true;
  }

  ingest(symbol: string, print: Print | null, broadcast = true) {
    if (!print || !this.markets.has(symbol)) return;
    if (!this.remember(symbol, print)) return;
    const list = this.trades.get(symbol) || [];
    list.unshift(print);
    if (list.length > 200) list.length = 200;
    this.trades.set(symbol, list);
    const now = Math.floor(Date.now() / 1000);
    for (const iv of INTERVALS) {
      if (iv.sec === 15) continue;
      if (this.chartFrom.get(symbol + ":" + iv.sec) === "feed") continue;
      const book = this.bookFor(symbol, iv.sec);
      const slot = bucket(print.time, iv.sec);
      const closedUntil = book.length ? book[book.length - 1].time : 0;
      if (book.length && slot < closedUntil && slot + iv.sec <= now) continue;
      const next = this.applyPrintTo(symbol, iv.sec, print);
      if (next && broadcast) this.emit(symbol, { type: "bar", symbol, sec: iv.sec, bar: next });
    }
    const window = this.bookFor(symbol, 1).filter((b) => b.time >= print.time - 60);
    const bar15 = roll(window, 15).at(-1) || fold(undefined, print, 15);
    upsert(this.bookFor(symbol, 15), bar15);
    if (broadcast) {
      if (this.chartFrom.get(symbol + ":15") !== "feed") this.emit(symbol, { type: "bar", symbol, sec: 15, bar: bar15 });
      this.emit(symbol, { type: "trade", symbol, trade: print });
    }
  }

  bookFor(symbol: string, sec: number) {
    let by = this.bars.get(symbol);
    if (!by) { by = new Map(); this.bars.set(symbol, by); }
    let bars = by.get(sec);
    if (!bars) { bars = []; by.set(sec, bars); }
    return bars;
  }

  barFromUpstream(c: any): Bar | null {
    const time = unix(c.time);
    const open = num(c.open) || num(c.markOpen);
    const high = num(c.high) || num(c.markHigh);
    const low = num(c.low) || num(c.markLow);
    const close = num(c.close) || num(c.markClose);
    if (time == null || open == null || high == null || low == null || close == null) return null;
    if (Math.min(open, high, low, close) <= 0) return null;
    const base = Math.abs(num(c.volume) || 0);
    const quote = Math.abs(num(c.volumeQuote) || base * close);
    return { time, open, high: Math.max(high, open, close), low: Math.min(low, open, close), close, volume: quote, baseVolume: base, count: Number(c.tradeCount) || 0 };
  }

  touchMark(symbol: string) {
    const row = this.markets.get(symbol);
    const px = row?.mark ?? row?.oracle ?? row?.mid;
    if (!(px != null && px > 0)) return;
    const now = Math.floor(Date.now() / 1000);
    for (const l of this.listeners) {
      if (l.symbol !== symbol || this.chartFrom.get(symbol + ":" + l.interval) !== "mark") continue;
      const book = this.bookFor(symbol, l.interval);
      const slot = bucket(now, l.interval);
      const prev = book[book.length - 1];
      if (!prev || prev.time !== slot) {
        const open = prev?.close ?? px;
        book.push({ time: slot, open, high: Math.max(open, px), low: Math.min(open, px), close: px, volume: 0, baseVolume: 0, count: 0 });
      } else {
        prev.close = px;
        prev.high = Math.max(prev.high, px);
        prev.low = Math.min(prev.low, px);
      }
      this.emit(symbol, { type: "bar", symbol, sec: l.interval, bar: book[book.length - 1] });
    }
  }


  retrying = new Map<string, number>();









  prefetchedAt = new Map<string, number>();
  /** when the venue's candles were last read to fill bars the feed carried (livecharts.venueFill) */
  venueFillAt = new Map<string, number>();
  /** charts whose feed bars hold some filled from the venue's candles right now */
  venueFilled = new Set<string>();
  /** charts whose venue candles did not come and are being asked for again (livevenue.seedLater) */
  seeding = new Set<string>();
  /** a reading of the venue's candles to fill a feed chart, while it is on its way */
  venueFilling = new Map<string, Promise<unknown>>();


  catchingUp = new Map<string, number>();










  setBook(symbol: string, book: Book): number {
    const next = (this.bookSeq.get(symbol) || 0) + 1;
    this.books.set(symbol, book);
    this.bookSeq.set(symbol, next);
    return next;
  }

  snapshot(symbol: string, interval: number, opts?: { bookLevels?: number }) {
    const bDef = basketBySymbol(symbol);
    const focus = bDef ? composeBasketRow(bDef, this.markets) : (this.markets.get(symbol) || this.list()[0] || null);
    const fullBook = bDef
      ? composeBasketBook(bDef, this.markets, this.books)
      : (focus ? this.books.get(focus.symbol) || null : null);
    const lim = opts?.bookLevels && opts.bookLevels > 0 ? opts.bookLevels : 0;
    const book = fullBook && lim ? { bids: fullBook.bids.slice(0, lim), asks: fullBook.asks.slice(0, lim), mid: fullBook.mid } : fullBook;
    const bookPartial = !!(fullBook && lim && (fullBook.bids.length > lim || fullBook.asks.length > lim));
    return {
      type: "hello",
      seq: this.eventSeq,
      bookSeq: focus ? (this.bookSeq.get(focus.symbol) || 0) : 0,
      bookPartial,
      now: Date.now(),
      ready: this.ready,
      error: this.error,
      markets: this.list(),
      focus: focus?.symbol || null,
      market: focus,
      book,
      trades: focus ? (this.trades.get(focus.symbol) || []).slice(0, 80) : [],
      interval,
    };
  }

  replaySince(symbol: string, interval: number, sinceSeq: number): { ok: true; seq: number; bookSeq: number; frames: Uint8Array[] } | { ok: false } {
    if (!Number.isSafeInteger(sinceSeq) || sinceSeq <= 0 || sinceSeq > this.eventSeq) return { ok: false };
    if (sinceSeq <= this.globalDroppedSeq) return { ok: false };
    const symBuf = this.symbolReplay.get(symbol);
    if (symBuf && sinceSeq <= symBuf.droppedSeq) return { ok: false };
    if (!symBuf && sinceSeq < this.eventSeq) return { ok: false };

    const out: { seq: number; frame: Uint8Array }[] = [];
    for (const e of this.globalReplay) {
      if (e.seq > sinceSeq) out.push({ seq: e.seq, frame: e.frame });
    }
    if (symBuf) {
      for (const e of symBuf.events) {
        if (e.seq <= sinceSeq) continue;
        if (e.sec !== undefined && e.sec !== interval) continue;
        out.push({ seq: e.seq, frame: e.frame });
      }
      if (symBuf.latestBook && symBuf.latestBook.seq > sinceSeq) {
        out.push({ seq: symBuf.latestBook.seq, frame: symBuf.latestBook.frame });
      }
    }
    out.sort((a, b) => a.seq - b.seq);
    return {
      ok: true,
      seq: this.eventSeq,
      bookSeq: this.bookSeq.get(symbol) || 0,
      frames: out.map((x) => x.frame),
    };
  }

  subscribe(symbol: string, interval: number, send: Listener) {
    const bDef = basketBySymbol(symbol);
    const slot = { symbol, interval, send };
    this.listeners.add(slot);
    if (bDef) {
      for (const leg of bDef.legs) {
        this.watched.add(leg.symbol);
        this.watchSymbol(leg.symbol);
        this.hydrateSoon(leg.symbol).catch(() => undefined);
      }
      let bSeq = 1;
      let lastBar: Bar | null = null;
      const timer = setInterval(() => {
        const row = composeBasketRow(bDef, this.markets);
        const book = composeBasketBook(bDef, this.markets, this.books);
        if (book) {
          const seq = ++this.eventSeq;
          const msg = { type: "book", symbol: bDef.symbol, bookSeq: ++bSeq, book };
          send(streamEncoder.encode(`id: ${seq}\ndata: ${JSON.stringify(msg)}\n\n`), { type: "book", conflateKey: "book", droppable: true, seq });
        }
        if (row && row.mark != null && row.mark > 0) {
          const seq = ++this.eventSeq;
          const statsMsg = { type: "stats", symbol: bDef.symbol, market: row };
          send(streamEncoder.encode(`id: ${seq}\ndata: ${JSON.stringify(statsMsg)}\n\n`), { type: "stats", conflateKey: "stats", droppable: true, seq });
          const nowS = Math.floor(Date.now() / 1000);
          const bucketT = Math.floor(nowS / Math.max(1, interval)) * Math.max(1, interval);
          const p = row.mark;
          if (!lastBar || lastBar.time !== bucketT) {
            lastBar = { time: bucketT, open: p, high: p, low: p, close: p, volume: 0, baseVolume: 0, count: 1 };
          } else {
            lastBar = { ...lastBar, high: Math.max(lastBar.high, p), low: Math.min(lastBar.low, p), close: p };
          }
          const barSeq = ++this.eventSeq;
          const barMsg = { type: "bar", symbol: bDef.symbol, sec: interval, bar: lastBar };
          send(streamEncoder.encode(`id: ${barSeq}\ndata: ${JSON.stringify(barMsg)}\n\n`), { type: "bar", conflateKey: `bar:${interval}`, droppable: true, seq: barSeq });
        }
      }, 1000);
      timer.unref?.();
      return () => {
        clearInterval(timer);
        this.listeners.delete(slot);
      };
    }
    this.watched.add(symbol);
    if (!this.symbolReplay.has(symbol)) this.symbolReplay.set(symbol, { droppedSeq: 0, events: [] });
    this.watchSymbol(symbol);
    this.hydrateSoon(symbol).catch(() => undefined);
    return () => this.listeners.delete(slot);
  }

  private recordSymbolReplay(symbol: string, msg: any, seq: number, frame: Uint8Array) {
    let buf = this.symbolReplay.get(symbol);
    if (!buf) {
      buf = { droppedSeq: 0, events: [] };
      this.symbolReplay.set(symbol, buf);
    }
    if (msg.type === "book") {
      buf.latestBook = { seq, bookSeq: Number(msg.bookSeq) || (this.bookSeq.get(symbol) || 0), frame };
      return;
    }
    const sec = typeof msg.sec === "number" ? msg.sec : undefined;
    // Conflate latest stats/forming-bar per key inside replay buffer so bursts do not evict trades.
    if (msg.type === "stats") {
      const idx = buf.events.findIndex((e) => e.type === "stats");
      if (idx >= 0) buf.events.splice(idx, 1);
    } else if (msg.type === "bar" && sec !== undefined) {
      const idx = buf.events.findIndex((e) => e.type === "bar" && e.sec === sec);
      if (idx >= 0) buf.events.splice(idx, 1);
    }
    buf.events.push({ seq, type: String(msg.type || ""), sec, frame });
    while (buf.events.length > REPLAY_SYMBOL_MAX) {
      const evicted = buf.events.shift();
      if (evicted && evicted.seq > buf.droppedSeq) buf.droppedSeq = evicted.seq;
    }
  }

  private metaFor(msg: any, seq: number): StreamFrameMeta {
    const type = String(msg?.type || "");
    if (type === "book" || type === "stats" || type === "mids" || type === "markets") {
      return { type, conflateKey: type, droppable: true, seq };
    }
    if ((type === "bar" || type === "bars") && typeof msg?.sec === "number") {
      return { type, conflateKey: `${type}:${msg.sec}`, droppable: true, seq };
    }
    return { type, droppable: true, seq };
  }

  emit(symbol: string, msg: any) {
    const hasWatched = this.watched.has(symbol);
    let hasListener = false;
    for (const l of this.listeners) {
      if (msg.type === "bar" || msg.type === "bars" || msg.type === "barsPatch" || msg.type === "trade" || msg.type === "book" || msg.type === "stats") {
        if (l.symbol !== symbol) continue;
        if ((msg.type === "bar" || msg.type === "bars" || msg.type === "barsPatch") && l.interval !== msg.sec) continue;
      }
      hasListener = true;
      break;
    }
    if (!hasListener && !hasWatched) return;

    const seq = ++this.eventSeq;
    const frame = streamEncoder.encode(`id: ${seq}\ndata: ${JSON.stringify(msg)}\n\n`);
    this.recordSymbolReplay(symbol, msg, seq, frame);
    if (!hasListener) return;

    const meta = this.metaFor(msg, seq);
    for (const l of this.listeners) {
      if (msg.type === "bar" || msg.type === "bars" || msg.type === "barsPatch" || msg.type === "trade" || msg.type === "book" || msg.type === "stats") {
        if (l.symbol !== symbol) continue;
        if ((msg.type === "bar" || msg.type === "bars" || msg.type === "barsPatch") && l.interval !== msg.sec) continue;
      }
      l.send(frame, meta);
    }
  }

  emitAll(msg: unknown) {
    if (!this.listeners.size && !this.watched.size) return;
    const seq = ++this.eventSeq;
    const frame = streamEncoder.encode(`id: ${seq}\ndata: ${JSON.stringify(msg)}\n\n`);
    const type = String((msg as { type?: string })?.type || "");
    // Conflate latest mids so high-frequency mid ticks never evict marketsPatch frames from replay.
    if (type === "mids") {
      const idx = this.globalReplay.findIndex((e) => e.type === "mids");
      if (idx >= 0) this.globalReplay.splice(idx, 1);
    }
    this.globalReplay.push({ seq, type, frame });
    while (this.globalReplay.length > REPLAY_GLOBAL_MAX) {
      const evicted = this.globalReplay.shift();
      if (evicted && evicted.seq > this.globalDroppedSeq) this.globalDroppedSeq = evicted.seq;
    }
    if (!this.listeners.size) return;
    const meta = this.metaFor(msg, seq);
    for (const l of this.listeners) l.send(frame, meta);
  }
}

type Part<T> = { [K in keyof T]: OmitThisParameter<T[K]> };
// the three groups are methods of the hub like any other: declared on its type here, put on its prototype below
export interface LiveHub extends Part<typeof chartMethods>, Part<typeof careMethods>, Part<typeof venueMethods> {}
Object.assign(LiveHub.prototype, chartMethods, careMethods, venueMethods);

export function matchSymbol(raw: string) {
  const want = raw.trim();
  const hub = live();
  if (!want) return "SOL";
  const bDef = basketBySymbol(want);
  if (bDef) return bDef.symbol;
  if (hub.markets.has(want)) return want;
  const lower = want.toLowerCase();
  for (const symbol of hub.markets.keys()) if (symbol.toLowerCase() === lower) return symbol;
  return want;
}

/** the hub if the server has started it; pages use this so a render never starts (or waits for) background work */
export function peekLive() { return g.__etLive || null; }
export function live() {
  if (!g.__etLive) g.__etLive = new LiveHub();
  g.__etLive.start();
  return g.__etLive;
}

export type Live = ReturnType<typeof live>;
