import "server-only";
import { aggregate, bucket, cover, fold, preferBar, present, roll, upsert, type Bar, type Print } from "../../charts/server/bars";
import { keepRecord } from "../../charts/server/barstore";
import { readTicking } from "../../charts/server/ticking";
import { INTERVALS, api } from "./livemarket";
import { dropLead } from "../../charts/model/holefill";
import type { LiveHub } from "./live";
import { egressFetch } from "../../../lib/server/egress";

/**
 * The venue's own history: its candles and its fills, read over HTTP when a chart first needs them and after the
 * stream reconnects, and folded into the bars the stream keeps current. The fallback when the reference feed has
 * nothing for a market, and the only source under one minute. Methods of the live hub
 * (features/perps/server/live.ts), kept in their own file; moved from it as written.
 */
/**
 * The venue's candles are asked for one at a time, a fixed pause apart. After a restart every market and timeframe
 * wants its candles at once; the venue answered that burst with 429s, the readings failed and were never made
 * again (seen on live 2026-11-14: NVDA drawn from 85 bars of fills, HYPE's hole unfilled, until the next restart).
 * A reading somebody is waiting for goes ahead of the ones made in the background.
 */
/**
 * The venue's own allowance, measured 2026-11-14 from one address: about thirty requests at once, then about one
 * and a half a second, and a 429 with "retry-after: 2" beyond that. Two of our processes share an address, so each
 * takes a burst of twelve and then one every 1.5 s.
 */
const VENUE_BURST = Math.max(1, Number(process.env.VENUE_BURST ?? 12));
const VENUE_GAP_MS = Math.max(50, Number(process.env.VENUE_GAP_MS ?? 1500));
const quietByMarket = new Map<string, Set<() => void>>();
export function promoteVenueRead(key: string) {
  const jobs = quietByMarket.get(key);
  if (!jobs) return;
  for (const job of jobs) {
    const i = venueQ.quiet.indexOf(job);
    if (i >= 0) venueQ.urgent.push(...venueQ.quiet.splice(i, 1));
  }
  quietByMarket.delete(key);
}
const venueQ = { pages: [] as (() => void)[], turn: 0, urgent: [] as (() => void)[], quiet: [] as (() => void)[], timer: null as ReturnType<typeof setTimeout> | null, freeAt: 0, tokens: VENUE_BURST, filledAt: Date.now() };
function venuePump() {
  if (venueQ.timer) return;
  const go = () => {
    venueQ.timer = null;
    const now = Date.now();
    if (now < venueQ.freeAt) return venuePump();
    // the allowance refills one request every gap, up to the burst
    const gained = Math.floor((now - venueQ.filledAt) / VENUE_GAP_MS);
    if (gained > 0) { venueQ.tokens = Math.min(VENUE_BURST, venueQ.tokens + gained); venueQ.filledAt += gained * VENUE_GAP_MS; }
    if (!venueQ.pages.length && !venueQ.urgent.length && !venueQ.quiet.length) return;
    if (venueQ.tokens < 1) { venueQ.freeAt = venueQ.filledAt + VENUE_GAP_MS; return venuePump(); }
    venueQ.tokens--;
    // Browsing history and background recovery both get a turn during a sustained burst.
    const turn = venueQ.turn++ % 4;
    const next = (turn === 0 && venueQ.pages.shift()) || (turn === 3 && venueQ.quiet.shift()) ||
      venueQ.urgent.shift() || venueQ.pages.shift() || venueQ.quiet.shift();
    next!();
    venueQ.freeAt = Math.max(venueQ.freeAt, now + 50);
    venuePump();
  };
  venueQ.timer = setTimeout(go, Math.max(0, venueQ.freeAt - Date.now()));
  venueQ.timer.unref?.();
}
function venueTurn(urgent: boolean, historyPage: boolean, key: string): Promise<void> {
  return new Promise(ok => {
    const grant = () => {
      const jobs = quietByMarket.get(key);
      jobs?.delete(grant);
      if (jobs && !jobs.size) quietByMarket.delete(key);
      ok();
    };
    if (!urgent && !historyPage) {
      const jobs = quietByMarket.get(key) || new Set<() => void>();
      jobs.add(grant);
      quietByMarket.set(key, jobs);
    }
    (historyPage ? venueQ.pages : urgent ? venueQ.urgent : venueQ.quiet).push(grant);
    venuePump();
  });
}
/** the venue said "too many": the allowance is spent, and everything waits as long as it asked */
function venueCool(ms: number) {
  venueQ.freeAt = Math.max(venueQ.freeAt, Date.now() + ms);
  venueQ.tokens = 0;
  // Reopen with one request. A long Retry-After must not refill the burst and hit the limit again.
  venueQ.filledAt = venueQ.freeAt - VENUE_GAP_MS;
}
export const venueQueue = () => ({ pages: venueQ.pages.length, urgent: venueQ.urgent.length, quiet: venueQ.quiet.length, gapMs: VENUE_GAP_MS, burst: VENUE_BURST });
/** pauses before asking again for candles that did not come: 15 s doubling to 5 min, for about a quarter of an hour */
const SEED_WAITS = [15_000, 30_000, 60_000, 120_000, 300_000, 300_000];

const closedPages = new Map<string, { bars: Bar[]; expires: number }>();
const paging = new Map<string, Promise<Bar[]>>();

async function readVenuePage(url: string, symbol: string, tf: string, urgent: boolean, before: number | undefined, parse: (row: unknown) => Bar | null) {
  let rows: any = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    await venueTurn(urgent, before !== undefined, symbol + ":" + tf);
    const r = await egressFetch(url, { lane: urgent ? "trade" : "bg", timeoutMs: 15_000 });
    if (r.status === 429) { venueCool(Math.max(2000, (Number(r.headers.get("retry-after")) || 2) * 1000) * (attempt + 1)); continue; }
    if (!r.ok) throw Error("Venue candles HTTP " + r.status);
    rows = await r.json();
    break;
  }
  if (!Array.isArray(rows)) throw Error("Venue candles unavailable");
  const bars: Bar[] = [];
  for (const row of rows) {
    const bar = parse(row);
    if (before !== undefined && (!bar || !Number.isSafeInteger(bar.time) || bar.time <= 0 || bar.time >= before)) {
      throw new Error("Venue returned an invalid history page");
    }
    if (bar) bars.push(bar);
  }
  bars.sort((a, b) => a.time - b.time);
  if (before !== undefined && bars.some((bar, i) => i > 0 && bar.time === bars[i - 1].time)) {
    throw new Error("Venue returned duplicate history bars");
  }
  return bars;
}

export const venueMethods = {
  /**
   * The venue's candles did not come. They are asked for again behind whatever was answered meanwhile, until they
   * do; then the chart (if it is still the venue's) is sent whole to whoever is looking. One such loop a chart.
   */
  seedLater(this: LiveHub, symbol: string, sec: number, tf: string) {
    const key = symbol + ":" + sec;
    if (this.seeding.has(key)) return;
    this.seeding.add(key);
    const again = async (n: number) => {
      await new Promise((r) => setTimeout(r, SEED_WAITS[Math.min(n, SEED_WAITS.length - 1)]));
      const ok = await this.seed(symbol, sec, tf).catch(() => false);
      if (!ok) { if (n + 1 < SEED_WAITS.length) return again(n + 1); this.seeding.delete(key); this.history.delete(key); return; }
      this.seeding.delete(key); this.history.add(key);
      if (this.chartFrom.get(key) === "trades") {
        this.chartNote.set(key, "venue candles");
        const row = this.markets.get(symbol);
        this.emitBars(symbol, sec, cover(this.bookFor(symbol, sec).slice(), sec, row?.mark ?? row?.oracle ?? row?.mid ?? null), true);
      }
    };
    again(0).catch(() => this.seeding.delete(key));
  },

  async ensureTrades(this: LiveHub, symbol: string, sec: number, urgent = false) {
    const iv = INTERVALS.find((i) => i.sec === sec);
    if (!iv) return;
    const key = symbol + ":" + sec;
    if (this.history.has(key)) { if (this.chartFrom.get(key) !== "feed") await this.reconcileVenue(symbol, sec, urgent); return; }
    const pending = this.historyLoading.get(key);
    if (pending) { if (urgent && iv.tf) promoteVenueRead(symbol + ":" + iv.tf); return pending; }
    const job = (async () => {
      try {
        if (sec === 1 || sec === 15) {
          await this.loadPrints(symbol, 1);
          this.rebuildFromPrints(symbol, 1);
          this.history.add(key);
          if (this.prints.get(symbol)?.length) this.loadPrints(symbol, 4).then(() => {
            this.rebuildFromPrints(symbol, 1);
            this.emitBars(symbol, 1, present(this.bookFor(symbol, 1), 1));
            this.emitBars(symbol, 15, present(roll(this.bookFor(symbol, 1), 15), 15));
          }).catch(() => undefined);
        } else if (iv.tf) {
          const ok = await this.seed(symbol, sec, iv.tf, urgent);
          if (!ok) {
            // the newest fills stand in for now (a short chart is better than none) and the candles are asked for again behind them
            if (!this.bookFor(symbol, sec).length) { await this.loadPrints(symbol, 2); this.rebuildFromPrints(symbol, sec); }
            if (this.bookFor(symbol, sec).length) this.chartNote.set(key, "fills; the venue's candles are being read");
            this.history.add(key);   // until seedLater settles it: no second reading is started meanwhile
            this.seedLater(symbol, sec, iv.tf);
            return;
          }
          this.history.add(key);
          const book = this.bookFor(symbol, sec);
          if (this.chartFrom.get(key) === "trades" && this.listeners.size) {
            const m = this.markets.get(symbol);
            this.emitBars(symbol, sec, cover(book.slice(), sec, m?.mark ?? m?.mid ?? null), true);
          }
          const since = book.length ? book[book.length - 1].time + sec : 0;
          // the candles are the answer; the newest fills only top up the last bar, so they follow behind it
          this.loadPrints(symbol, 1).then(() => {
            let last: Bar | null = null;
            for (const p of this.prints.get(symbol) || []) if (p.time >= since) last = this.applyPrintTo(symbol, sec, p) || last;
            if (last && this.chartFrom.get(key) !== "feed") this.emit(symbol, { type: "bar", symbol, sec, bar: last });
          }).catch(() => undefined);
        }
      } catch { this.history.delete(key); }
    })().finally(() => this.historyLoading.delete(key));
    this.historyLoading.set(key, job);
    return job;
  },

  rebuildFromPrints(this: LiveHub, symbol: string, sec: number) {
    const built = aggregate(this.prints.get(symbol) || [], sec);
    const book = this.bookFor(symbol, sec);
    book.length = 0;
    for (const bar of built) book.push(bar);
  },

  applyPrintTo(this: LiveHub, symbol: string, sec: number, print: Print): Bar | null {
    const key = sec + "|" + print.id;
    if (this.applied.has(key)) return null;
    this.applied.add(key);
    if (this.applied.size > 200000) this.applied = new Set([...this.applied].slice(-100000));
    const book = this.bookFor(symbol, sec);
    const slot = bucket(print.time, sec);
    const last = book.find((b) => b.time === slot);
    const next = fold(last, print, sec);
    upsert(book, next);
    return next;
  },

  async venuePage(this: LiveHub, symbol: string, tf: string, limit: number, urgent: boolean, before?: number): Promise<Bar[]> {
    const url = `${api()}/v1/candles/${encodeURIComponent(symbol)}?timeframe=${encodeURIComponent(tf)}&limit=${limit}` + (before === undefined ? "" : "&endTime=" + (before * 1000 - 1));
    const read = () => readVenuePage(url, symbol, tf, urgent, before, row => this.barFromUpstream(row));
    if (before === undefined) return read();
    const cached = closedPages.get(url);
    if (cached) {
      closedPages.delete(url);
      if (cached.expires > Date.now()) { closedPages.set(url, cached); return cached.bars; }
    }
    const pending = paging.get(url);
    if (pending) return pending;
    if (paging.size >= 24) throw new Error("Venue history queue full");
    const job = read().then(bars => {
      const sec = INTERVALS.find(iv => iv.tf === tf)?.sec;
      if (sec && before <= Math.floor(Date.now() / (1000 * sec)) * sec && bars.some(b => b.count > 0 || b.volume > 0 || b.high !== b.low)) {
        if (closedPages.size >= 128) closedPages.delete(closedPages.keys().next().value!);
        closedPages.set(url, { bars, expires: Date.now() + 15 * 60_000 });
      }
      return bars;
    }).finally(() => paging.delete(url));
    paging.set(url, job);
    return job;
  },

  async seed(this: LiveHub, symbol: string, sec: number, tf: string, urgent = false, limit = 2500) {
    const rows = await this.venuePage(symbol, tf, limit, urgent).catch(() => []);
    if (!rows.length) return false;
    const now = Math.floor(Date.now() / 1000);
    const book = this.bookFor(symbol, sec);
    // without the flat bars the venue pads in before the market's first trade (features/charts/model/holefill.ts dropLead)
    const built = limit === 2500 ? dropLead(rows) : rows;
    if (!built.length) return false;
    this.chartNote.set(symbol + ":" + sec, "venue candles");
    // Merge a REST page once. Sorting the whole book for each inserted candle stalled other markets.
    let lo = 0, hi = book.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (book[mid].time < built[0].time) lo = mid + 1; else hi = mid;
    }
    const merged = new Map(book.slice(lo).map(b => [b.time, b]));
    for (const bar of built) merged.set(bar.time, preferBar(merged.get(bar.time), bar, sec, now));
    const ordered = [...merged.values()].sort((a, b) => a.time - b.time);
    book.splice(lo, book.length - lo, ...ordered);
    if (book.length > 4000) book.splice(0, book.length - 4000);
    if (limit === 2500) {
      const observed = book.findIndex(b => b.count > 0 || b.volume > 0 || b.high !== b.low);
      if (observed > 0) book.splice(0, observed);
    }
    this.venueFailedSince.delete(symbol + ":" + sec);
    this.venueChecked.set(symbol + ":" + sec, Math.min(now - now % sec, built[built.length - 1].time));
    return true;
  },

  /** Reconcile missed websocket buckets from the same venue. One request per series, bounded by the shared venue limiter. */
  reconcileVenue(this: LiveHub, symbol: string, sec: number, urgent: boolean): Promise<void> | undefined {
    const key = symbol + ":" + sec;
    const tf = INTERVALS.find(i => i.sec === sec)?.tf;
    if (!tf || sec < 60 || !this.history.has(key) || this.seeding.has(key)) return;
    const pending = this.venueChecking.get(key);
    if (pending) { if (urgent) promoteVenueRead(symbol + ":" + tf); return pending; }
    const now = Date.now(), checked = this.venueChecked.get(key) || 0;
    if (Math.floor(now / (1000 * sec)) <= Math.floor(checked / sec) ||
        now - (this.venueAttempt.get(key) || 0) < 30_000) return;
    this.venueAttempt.set(key, now);
    const limit = Math.min(2500, Math.max(4, Math.ceil((now / 1000 - checked) / sec) + 3));
    const job = (async () => {
      const book = this.bookFor(symbol, sec);
      const floor = Math.floor(now / 1000 / sec) * sec;
      const counted = new Map(book.filter(b => b.time >= floor - limit * sec && b.time < floor).map(b => [b.time, b.count || 0]));
      if (!await this.seed(symbol, sec, tf, urgent, limit)) {
        this.venueRepairs.failed++;
        if (!this.venueFailedSince.has(key)) this.venueFailedSince.set(key, Date.now());
        return;
      }
      this.venueRepairs.checked++;
      const restored = book.filter(b => b.time < floor && b.time >= floor - limit * sec && (b.count || 0) > (counted.get(b.time) || 0)).length;
      this.venueRepairs.restored += restored;
      if (this.chartFrom.get(key) !== "trades") return;
      const m = this.markets.get(symbol);
      keepRecord(key, "venue", book, sec);
      this.emitBars(symbol, sec, cover(book.slice(), sec, m?.mark ?? m?.mid ?? null), restored > 0);
    })().finally(() => this.venueChecking.delete(key));
    this.venueChecking.set(key, job);
    return job;
  },

  async loadPrints(this: LiveHub, symbol: string, pages: number) {
    let cursor = "";
    for (let i = 0; i < pages; i++) {
      const url = `${api()}/v1/trades/${encodeURIComponent(symbol)}/fills?limit=500` + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
      const r = await egressFetch(url, { lane: "bg", timeoutMs: 10_000 });
      if (!r.ok) return;
      const body = await r.json();
      const rows = Array.isArray(body?.data) ? body.data : [];
      for (const row of rows) {
        const print = this.printFromRest(symbol, row);
        if (print) this.remember(symbol, print);
      }
      if (!body?.hasMore || !body?.nextCursor) return;
      cursor = String(body.nextCursor);
    }
  },

  async refreshTail(this: LiveHub, symbol: string, sec: number) {
    const iv = INTERVALS.find((i) => i.sec === sec);
    if (!iv) return;
    const key = symbol + ":" + sec;
    if (this.chartFrom.get(key) === "feed") {
      const series = this.chartSeries.get(key);
      const row = this.markets.get(symbol);
      const page = await readTicking(symbol, sec, 1, row?.mark ?? row?.mid, true, row?.category);
      if (!page?.bars.length || page.name !== series || this.chartSeries.get(key) !== series || this.chartFrom.get(key) !== "feed") return;
      const merged = this.mergeFeed(key, page.bars);
      this.emitBars(symbol, sec, this.referenceBars(key, merged, sec));
      return;
    }
    if (sec === 1 || sec === 15) {
      await this.loadPrints(symbol, 1);
      const since = Math.floor(Date.now() / 1000) - 180;
      for (const p of this.prints.get(symbol) || []) if (p.time >= since) this.applyPrintTo(symbol, 1, p);
      return;
    }
    if (!iv.tf) return;
    await this.seed(symbol, sec, iv.tf);
    const book = this.bookFor(symbol, sec);
    const since = book.length ? book[book.length - 1].time + sec : 0;
    await this.loadPrints(symbol, 1);
    for (const p of this.prints.get(symbol) || []) if (p.time >= since) this.applyPrintTo(symbol, sec, p);
    this.emitBars(symbol, sec, present(this.bookFor(symbol, sec), sec));
  },
};
