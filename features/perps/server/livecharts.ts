import "server-only";
import { cover, roll, type Bar } from "../../charts/server/bars";
import { feedState, readTickingBefore, readTicking, type TickingPage } from "../../charts/server/ticking";
import { leaps } from "../../charts/model/barsource";
import { mendFromFiner, widenFromFiner } from "../../charts/model/barmend";
import { fromStore } from "../../charts/model/barstore";
import { anyRecord, keepRecord, loadRecord, recordOf } from "../../charts/server/barstore";
import { endsCarried, fillFromVenue, hasCarried, hasDisplayWindow } from "../../charts/model/holefill";
import { INTERVALS } from "./livemarket";
import { promoteVenueRead } from "./livevenue";
import type { LiveHub } from "./live";

/**
 * The answer to "this market's candles, at this timeframe": which source they come from (the reference feed, the
 * venue's own candles, a line carried from the mark), how the feed's pages become a chart's bars, how the answer
 * is refreshed behind a visitor and deepened when they scroll back. Methods of the live hub
 * (features/perps/server/live.ts), kept in their own file; moved from it as written.
 */
/** how long bars from the reference feed stand in for it when it stops answering; past this the venue's candles do */
const FEED_KEEP_MS = 5 * 60_000;

export const chartMethods = {
  referenceBars(this: LiveHub, key: string, raw: Bar[], sec: number, mark: number | null = null, end?: number): Bar[] {
    const openPrice = this.chartSeries.get(key)?.startsWith("eq:US:") ? "source" : "previous-close";
    return cover(raw, sec, mark, end, openPrice);
  },

  /**
   * The reference feed's candles have arrived for a chart. If whoever is looking was answered from another source
   * meanwhile — the venue's own candles, or a line carried from the mark, which is what a chart gets when the feed
   * does not answer at first (it is slow right after a restart, when every market loads at once) — they are sent
   * the whole series. A patch would be merged into their bars from the other source: a flat run of the venue's
   * last trade with the reference's newest bars stuck on its end and a bar stretched between the two prices
   * (seen live on NVDA and TSLA, 2026-11-12).
   */
  adoptFeed(this: LiveHub, symbol: string, sec: number, merged: Bar[], name: string) {
    const key = symbol + ":" + sec;
    const was = this.chartFrom.get(key);
    this.chartFrom.set(key, "feed");
    this.chartNote.set(key, "ticking " + name);
    this.chartAt.set(key, Date.now());
    if (was && was !== "feed") this.emitBars(symbol, sec, this.referenceBars(key, merged, sec), true);
    return was;
  },

  /**
   * A page from the reference feed becomes a chart's bars. The feed can hold several series for one market and the
   * choice between them can change (features/charts/model/feedpick.ts): bars of the series drawn until now are then dropped, never
   * merged with the new one's, and whoever is looking is sent the whole series — the same rule as between sources.
   *
   * The whole series is also sent when the feed's bars leap forward by more than one bar (the earlier answer was
   * an old copy, or the feed was away). Whoever holds the earlier version holds flat bars, carried at the old
   * price, where the real ones are now; a patch is merged into a shown bar keeping its open and widening its range
   * (right for the bar that is forming), which would stretch every one of them from the old price to the real one.
   */
  takeFeed(this: LiveHub, symbol: string, sec: number, page: TickingPage): { merged: Bar[]; whole: boolean } {
    const key = symbol + ":" + sec;
    const before = this.chartSeries.get(key);
    const other = !!before && before !== page.name;
    if (other) { this.chartRaw.delete(key); this.chartDeep.delete(key); this.chartOlder.delete(key); }
    const reached = other ? undefined : this.chartNewest.get(key);
    const leapt = leaps(reached, page.newest, sec);
    this.chartSeries.set(key, page.name);
    this.chartNewest.set(key, page.newest);
    const merged = this.mergeFeed(key, page.bars);
    const was = this.adoptFeed(symbol, sec, merged, page.name);
    // bars the feed carried: the venue's candles are read behind this (once, then each minute while the newest bar
    // is still carried) and the mended series goes to whoever is looking. Nobody has to ask for the chart again.
    const fill = this.venueFill(symbol, sec, merged);
    if (fill) fill.then(() => {
      const cur = this.chartRaw.get(key);
      if (!cur || this.chartFrom.get(key) !== "feed") return;
      const again = this.mended(key, cur);
      if (again !== cur) { this.chartRaw.set(key, again); this.emitBars(symbol, sec, this.referenceBars(key, again, sec)); }
    }).catch(() => undefined);
    // bars that stop minutes before now are not recent, whenever they were read: the next request reads again
    if (page.behind) this.chartAt.set(key, 0);
    const sent = !!was && was !== "feed";
    if ((other || leapt) && !sent) this.emitBars(symbol, sec, this.referenceBars(key, merged, sec), true);
    return { merged, whole: sent || other || leapt };
  },

  async candles(this: LiveHub, symbol: string, sec: number, prefetch = true, served = true): Promise<Bar[]> {
    const iv = INTERVALS.find((i) => i.sec === sec);
    if (!iv) return [];
    if (served) this.chartServed.set(symbol + ":" + sec, Date.now());
    if (!this.ready) await this.refreshMarkets().catch(() => undefined);
    // market detail (mark, book) only blocks the chart when we know nothing about the market yet
    const known = this.markets.get(symbol);
    const hydrating = this.hydrateSoon(symbol, served);

    const key = symbol + ":" + sec;
    // our own record of this chart, read from disk the first time it is asked for (features/charts/server/barstore.ts)
    if (sec >= 60) {
      await loadRecord(key, sec);
      const saved = recordOf(key, "venue");
      if (saved && !this.restoredRecords.has(saved.by)) {
        this.restoredRecords.add(saved.by);
        // The other process may already have the fills the current socket missed.
        // Restore closed observations only, including holes *inside* the in-memory book.
        const book = this.bookFor(symbol, sec);
        const byTime = new Map(book.map(b => [b.time, b]));
        let changed = false;
        for (const bar of saved.bars) {
          const have = byTime.get(bar.time);
          if (!have || (bar.count || 0) > have.count || (!have.volume && (bar.volume || 0) > 0)) {
            byTime.set(bar.time, bar as Bar); changed = true;
          }
        }
        if (changed) {
          const restored = [...byTime.values()].sort((a,b) => a.time - b.time).slice(-4000);
          book.splice(0, book.length, ...restored);
          if (this.chartFrom.get(key) === "trades" && this.listeners.size)
            this.emitBars(symbol, sec, cover(restored, sec, known?.mark ?? known?.mid ?? null), true);
        }
      }
    }
    if (!(known?.mark ?? known?.mid) && !anyRecord(key) && !this.chartRaw.has(key) && !this.bookFor(symbol, sec).length) await hydrating;
    // whoever opens one timeframe tends to click the next: load the others behind this answer
    if (sec >= 60 && prefetch) setTimeout(() => this.prefetchFrames(symbol, sec), 50);
    let raw: Bar[] = [];
    let kind: "feed" | "trades" | "mark" = "trades";
    // Two sources: the reference feed and the venue's own candles. When it is not yet known whether the feed has
    // this market, both are asked at once, so a market the feed lacks costs one wait, not two in a row.
    const venue = sec >= 60 && feedState(symbol) === "unknown" && this.markets.has(symbol) ? this.ensureTrades(symbol, sec, served) : null;
    if (sec >= 60) {
      // a coarse chart is mended from the minutes of the same series (see `mended`): they are read alongside,
      // and waited for a moment so the first answer is already whole
      const minutes = sec > 60 ? this.ensureFeed(symbol, 60, true).catch(() => null) : null;
      // With our record of this chart to draw from, the feed is waited for a moment only. After a restart its
      // readings queue for many seconds (18 s and 28 s were measured for one chart); the record is drawn now, and
      // the feed's bars replace it over the stream when they come (adoptFeed, the 2 s refresh of a watched chart).
      const feeding = this.ensureFeed(symbol, sec, !served);
      // Without a record the wait is longer but still bounded (a visitor was kept 28 s for one chart in the rush
      // after a restart): the venue's candles or the mark answer, and the feed's bars follow over the stream.
      const venueReady = this.chartFrom.get(key) === "trades" && this.bookFor(symbol, sec).length > 0;
      const cached = this.chartFrom.get(key) === "feed" ? this.chartRaw.get(key) : null;
      const newest = (cached?.at(-1)?.time || 0) + sec;
      const recent = cached && newest >= Date.now() / 1000 - FEED_KEEP_MS / 1000 ? cached : null;
      const waitMs = venueReady ? 0 : recent || anyRecord(key) ? 600 : 4000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let fed = await Promise.race([feeding.catch(() => null), new Promise<Bar[] | null>(ok => {
        timer = setTimeout(() => ok(recent), waitMs);
      })]).finally(() => clearTimeout(timer));
      if (fed?.length) {
        // bars the feed carried with no trade are filled from the venue's own candles (see `venueFill`)
        const fill = this.venueFill(symbol, sec, fed, served);
        if (minutes || fill) {
          const evidence = Promise.all([minutes, fill]);
          if (hasDisplayWindow(fed, sec, Date.now() / 1000)) {
            const series = this.chartSeries.get(key);
            void evidence.then(() => {
              if (this.chartFrom.get(key) !== "feed" || this.chartSeries.get(key) !== series) return;
              const current = this.chartRaw.get(key);
              if (!current) return;
              const repaired = this.mended(key, current);
              if (repaired !== current) {
                this.chartRaw.set(key, repaired);
                this.emitBars(symbol, sec, this.referenceBars(key, repaired, sec), true);
              }
            }).catch(() => undefined);
          } else {
            let deadline: ReturnType<typeof setTimeout> | undefined;
            try { await Promise.race([evidence, new Promise(ok => { deadline = setTimeout(ok, 1500); })]); }
            finally { clearTimeout(deadline); }
          }
          const whole = this.mended(key, fed);
          if (whole !== fed) { this.chartRaw.set(key, whole); fed = whole; }
        }
      }
      if (fed?.length) { raw = fed; kind = "feed"; }
    }
    if (!raw.length && this.markets.has(symbol)) {
      // The venue's candles are waited for a moment only: its readings take turns (livevenue.ts), and after a restart
      // the turn can be minutes away. The chart is answered from what there is (our record, the newest fills) and
      // the candles go out over the stream when they come.
      const job = venue || this.ensureTrades(symbol, sec, served);
      const held = this.bookFor(symbol, sec === 15 ? 1 : sec).length > 0;
      const late = held || await Promise.race([job.then(() => false, () => false), new Promise<boolean>((ok) => setTimeout(() => ok(true), anyRecord(key) ? 150 : 3000))]);
      if (late && !held) job.then(() => {
        const book = this.bookFor(symbol, sec);
        if (!book.length || this.chartFrom.get(key) === "feed") return;
        this.chartFrom.set(key, "trades"); this.chartNote.set(key, "venue candles");
        const m = this.markets.get(symbol);
        keepRecord(key, "venue", book, sec);
        this.emitBars(symbol, sec, cover(book.slice(), sec, m?.mark ?? m?.oracle ?? m?.mid ?? null), true);
      }).catch(() => undefined);
      raw = sec === 15 ? roll(this.bookFor(symbol, 1), 15) : this.bookFor(symbol, sec).slice();
      if (raw.length) kind = "trades";
    }
    // Neither source answered (both are slow for minutes after a restart, and either can be away): the chart is
    // drawn from our record of it instead of a flat line from the mark, and the sources are asked again behind it.
    let fromRecord = false;
    if (!raw.length && sec >= 60) {
      const kept = anyRecord(key);
      if (kept) {
        raw = kept.bars.slice(); fromRecord = true;
        if (kept.series === "venue") { kind = "trades"; const book = this.bookFor(symbol, sec); if (!book.length) book.push(...raw); }
        else { kind = "feed"; this.chartRaw.set(key, raw); this.chartSeries.set(key, kept.series); this.chartAt.set(key, 0); }
      }
    } else if (raw.length && sec >= 60) {
      const series = kind === "feed" ? this.chartSeries.get(key) || "" : "venue";
      keepRecord(key, series, raw, sec);
      // what the record holds from before the source's oldest bar: the chart reaches further back than the source does
      const rec = recordOf(key, series);
      if (rec && rec.bars[0].time < raw[0].time) raw = [...rec.bars.filter((b) => b.time < raw[0].time), ...raw] as Bar[];
    }
    const row = this.markets.get(symbol);
    const px = row?.mark ?? row?.oracle ?? row?.mid ?? null;
    const bars = kind === "feed" ? this.referenceBars(key, raw, sec, px) : cover(raw, sec, px);
    if (fromRecord) {
      this.chartNote.set(key, "our record of " + (kind === "feed" ? "ticking " + this.chartSeries.get(key) : "venue candles") + "; the sources are being read");
      this.retryHistory(symbol, sec);
    } else if (!raw.length && bars.length) {
      kind = "mark";
      this.chartNote.set(key, "no history yet; carried from the mark");
      this.retryHistory(symbol, sec);
    } else if (kind === "feed") {
      // the series by name: a note left by the venue's candles, read alongside while the feed was unknown, must not stay
      const series = this.chartSeries.get(key);
      this.chartNote.set(key, (series ? "ticking " + series : "reference") + (this.venueFilled.has(key) ? "; bars the feed has no trades for, from venue candles" : ""));
    } else if (raw.length) {
      this.chartNote.set(key, this.chartNote.get(key) || "venue candles");
      // The feed did not answer, and it is not known to lack this market: the venue's own candles stand in for
      // now, and the feed is asked again behind this answer (adoptFeed then sends the whole series).
      if (sec >= 60 && feedState(symbol) !== "no") this.retryHistory(symbol, sec);
    }
    this.chartFrom.set(key, kind);
    return bars;
  },

  /**
   * A chart answered from the mark alone is a flat line. Both sources are asked again behind that answer (after
   * 2 s, 6 s and 15 s) and the real candles go out over the stream to whoever is looking, with no reload.
   */
  retryHistory(this: LiveHub, symbol: string, sec: number) {
    const key = symbol + ":" + sec;
    if (this.retrying.has(key) || sec < 60) return;
    this.retrying.set(key, Date.now());
    const waits = [2000, 6000, 15000];
    const attempt = async (n: number) => {
      try {
        this.chartMiss.delete(key);
        const was = this.chartFrom.get(key);
        const fed = await this.ensureFeed(symbol, sec).catch(() => null);
        // ensureFeed sends the whole series itself when the source changes (adoptFeed); the mark-only case, whose
        // source was recorded as "mark", is covered by that too. Send it here only if nothing changed hands.
        if (fed?.length) { if (was === "feed") this.emitBars(symbol, sec, this.referenceBars(key, fed, sec), true); return this.retrying.delete(key); }
        if (this.chartFrom.get(key) === "trades" && this.bookFor(symbol, sec).length) { if (n + 1 < waits.length) setTimeout(() => attempt(n + 1), waits[n + 1]); else this.retrying.delete(key); return; }
        await this.ensureTrades(symbol, sec);
        const book = this.bookFor(symbol, sec);
        if (book.length) {
          this.chartFrom.set(key, "trades");
          const row = this.markets.get(symbol);
          this.emitBars(symbol, sec, cover(book.slice(), sec, row?.mark ?? row?.oracle ?? row?.mid ?? null), true);
          return this.retrying.delete(key);
        }
      } catch { /* the next try */ }
      if (n + 1 < waits.length) setTimeout(() => attempt(n + 1), waits[n + 1]); else this.retrying.delete(key);
    };
    setTimeout(() => attempt(0), waits[0]);
  },

  mergeFeed(this: LiveHub, key: string, incoming: Bar[]) {
    const prev = this.chartRaw.get(key) || [];
    const start = incoming[0]?.time ?? 0;
    const older = prev.filter((b) => b.time < start);
    const merged = this.mended(key, [...older, ...incoming].sort((a, b) => a.time - b.time));
    this.chartRaw.set(key, merged);
    return merged;
  },

  /**
   * Coarse bars the feed carried over minutes that traded, built from the 1-minute bars of the same series
   * (features/charts/model/barmend.ts). Only when those are in memory and are of the series these bars are from.
   */
  mended(this: LiveHub, key: string, bars: Bar[]): Bar[] {
    const cut = key.lastIndexOf(":");
    const sec = Number(key.slice(cut + 1));
    let out = bars;
    const fineKey = key.slice(0, cut) + ":60";
    const fine = sec > 60 ? this.chartRaw.get(fineKey) : undefined;
    if (fine?.length && this.chartSeries.get(fineKey) === this.chartSeries.get(key)) out = mendFromFiner(bars, fine, sec);
    // what the series itself cannot mend (the feed lost the trades on every timeframe): the venue's own candles,
    // when they are in memory (features/charts/model/holefill.ts)
    if (sec >= 60 && this.venueFillAt.has(key) && hasCarried(out)) {
      const filled = fillFromVenue(out, this.bookFor(key.slice(0, cut), sec));
      if (filled !== out) this.venueFilled.add(key); else this.venueFilled.delete(key);
      out = filled;
    }
    // a bucket this source now hands back empty, or with fewer trades than we once saw, is our record's bar
    const series = this.chartSeries.get(key);
    const rec = sec >= 60 && series ? recordOf(key, series) : null;
    if (rec) out = fromStore(out, rec.by, sec, Math.floor(Date.now() / 1000));
    // a coarse bar that lacks trades its (mended, filled) finer bars hold is completed from them: minutes first, then hours for the day and four-hour bars
    if (fine?.length && this.chartSeries.get(fineKey) === series) out = widenFromFiner(out, fine, sec);
    if (sec > 3600) {
      const hourKey = key.slice(0, cut) + ":3600", hours = this.chartRaw.get(hourKey);
      if (hours?.length && this.chartSeries.get(hourKey) === series) out = widenFromFiner(out, hours, sec, 3600);
    }
    if (out !== bars) this.audit.mended++;
    return out;
  },

  /**
   * The venue's own candles for a chart whose feed bars hold a carried stretch: read once, and again (at most
   * once a minute) while the newest bar is still carried, because the venue's candles of a chart drawn from the
   * feed are not kept current by its trades. Null when there is nothing to read.
   */
  venueFill(this: LiveHub, symbol: string, sec: number, fed: Bar[], urgent = false): Promise<unknown> | null {
    const iv = INTERVALS.find((i) => i.sec === sec);
    if (!iv?.tf || sec < 60 || !this.markets.has(symbol) || !hasCarried(fed)) return null;
    const key = symbol + ":" + sec;
    const flying = this.venueFilling.get(key);
    if (flying) { if (urgent) promoteVenueRead(symbol + ":" + iv.tf); return flying; }
    const at = this.venueFillAt.get(key);
    if (at !== undefined && !(endsCarried(fed) && Date.now() - at > 60_000)) return null;
    this.venueFillAt.set(key, Date.now());
    const note = this.chartNote.get(key);
    // asked again, with growing pauses, until the candles come: a reading refused in the rush after a restart is not the end of it
    const waits = [15_000, 30_000, 60_000, 120_000, 300_000];
    const read = async (n: number): Promise<void> => {
      const ok = await this.seed(symbol, sec, iv.tf as string, urgent).catch(() => false);
      // `seed` notes the chart as the venue's; it is still the feed's series, with some bars filled
      if (note !== undefined && this.chartFrom.get(key) === "feed") this.chartNote.set(key, note);
      if (ok) return;
      if (n >= waits.length) { this.venueFillAt.delete(key); return; }   // given up for now: the next reading starts over
      await new Promise((r) => setTimeout(r, waits[n]));
      return read(n + 1);
    };
    const job = read(0).finally(() => this.venueFilling.delete(key));
    this.venueFilling.set(key, job);
    return job;
  },

  /** Other minute-and-up timeframes of a market, one at a time, at most every two minutes. */
  async prefetchFrames(this: LiveHub, symbol: string, except: number) {
    const last = this.prefetchedAt.get(symbol) || 0;
    if (Date.now() - last < 120_000) return;
    this.prefetchedAt.set(symbol, Date.now());
    for (const iv of INTERVALS) {
      if (iv.sec < 60 || iv.sec === except) continue;
      const key = symbol + ":" + iv.sec;
      if (this.chartLoading.has(key) || Date.now() - (this.chartAt.get(key) || 0) < 60_000) continue;
      await this.ensureFeed(symbol, iv.sec, true).catch(() => undefined);
    }
  },

  /** `bg`: nobody is waiting for this chart (warming, the sweep): its reads queue behind the ones somebody is. */
  async ensureFeed(this: LiveHub, symbol: string, sec: number, bg = false): Promise<Bar[] | null> {
    const key = symbol + ":" + sec;
    if ((this.chartMiss.get(key) || 0) > Date.now()) return null;
    const cached = this.chartRaw.get(key);
    const at = this.chartAt.get(key) || 0;
    if (this.chartFrom.get(key) === "feed" && cached?.length && Date.now() - at < 1500) return cached;
    // stale-while-revalidate: a chart under two minutes old answers now, the refresh runs behind it
    // (live listeners get the changed bars over the stream)
    if (this.chartFrom.get(key) === "feed" && cached?.length && Date.now() - at < 120_000) {
      if (!this.chartLoading.has(key)) {
        const row = this.markets.get(symbol);
        const job = readTicking(symbol, sec, 1, row?.mark ?? row?.mid, bg, row?.category).then((page) => {
          if (!page?.bars.length) return;
          const took = this.takeFeed(symbol, sec, page);
          if (!took.whole) this.emitBars(symbol, sec, this.referenceBars(key, took.merged, sec));
          if (page.hasMore) this.deepen(symbol, sec);
        }).catch(() => undefined).finally(() => this.chartLoading.delete(key));
        this.chartLoading.set(key, job);
      }
      return cached;
    }
    const inflight = this.chartLoading.get(key);
    if (inflight) { await inflight; if (this.chartFrom.get(key) === "feed") return this.chartRaw.get(key) || null; }
    const shared = this.coldFeed.get(key);
    if (shared) return shared;
    const job = (async () => {
      const row = this.markets.get(symbol);
      const page = await readTicking(symbol, sec, 1, row?.mark ?? row?.mid, bg, row?.category);
      if (!page?.bars.length) {
        // The feed did not answer. Bars it gave in the last few minutes still stand. Older ones do not: filled flat
        // up to now with the last bar pulled to the mark they are a chart of nothing (they used to be handed out as
        // the reference at any age), and the venue's own candles draw the market until the feed answers again.
        if (this.chartFrom.get(key) === "feed" && cached?.length && Date.now() - at < FEED_KEEP_MS) return cached;
        this.chartMiss.set(key, Date.now() + 60 * 1000);
        return null;
      }
      this.chartMiss.delete(key);
      const { merged } = this.takeFeed(symbol, sec, page);
      if (page.behind) this.catchUp(symbol, sec); else if (page.hasMore) this.deepen(symbol, sec);
      return merged;
    })().finally(() => this.coldFeed.delete(key));
    this.coldFeed.set(key, job);
    return job;
  },

  /**
   * The feed's answer stops minutes before now even after asking again (its copy was very old, or the re-read was
   * refused). takeFeed does not stamp such bars as recent, so the next request reads again; and they are read again
   * from here after 3 s and 10 s, so whoever was handed them gets the rest over the stream.
   */
  catchUp(this: LiveHub, symbol: string, sec: number) {
    const key = symbol + ":" + sec;
    if (this.catchingUp.has(key)) return;
    this.catchingUp.set(key, Date.now());
    const again = async (n: number) => {
      const row = this.markets.get(symbol);
      const page = await readTicking(symbol, sec, 1, row?.mark ?? row?.mid, true, row?.category).catch(() => null);
      if (page?.bars.length) {
        const took = this.takeFeed(symbol, sec, page);
        if (!took.whole) this.emitBars(symbol, sec, this.referenceBars(key, took.merged, sec));
        if (!page.behind) { if (page.hasMore) this.deepen(symbol, sec); this.catchingUp.delete(key); return; }
      }
      if (n) this.catchingUp.delete(key); else setTimeout(() => again(1), 7000);
    };
    setTimeout(() => again(0), 3000);
  },

  /**
   * The first answer is a single page (180-600 bars) so a chart opens fast; this pulls four pages behind it.
   * A failed pull (the feed is busy right after a restart, when every market loads at once) is retried with
   * a growing pause until it succeeds — it used to be tried once and the chart stayed a week deep forever.
   */
  deepen(this: LiveHub, symbol: string, sec: number) {
    const key = symbol + ":" + sec;
    const st = this.chartOlder.get(key) || { tries: 0, at: 0, done: false, busy: false };
    this.chartOlder.set(key, st);
    if (st.done || st.busy) return;
    if ((this.chartRaw.get(key)?.length || 0) >= 1800) { st.done = true; return; }
    if (Date.now() - st.at < Math.min(300_000, 8_000 * 2 ** st.tries)) return;
    st.busy = true; st.at = Date.now();
    const row = this.markets.get(symbol);
    readTicking(symbol, sec, 4, row?.mark ?? row?.mid, true, row?.category).then((more) => {
      const had = this.chartRaw.get(key)?.length || 0;
      // pages of another series than the chart is drawn from now (it was chosen again meanwhile) are not its history
      if (!more?.bars.length || more.bars.length <= Math.min(had, 600) || more.name !== this.chartSeries.get(key)) { st.tries++; return; }
      const next = this.mergeFeed(key, more.bars);
      st.done = next.length >= 1800 || !more.hasMore;
      if (!st.done) st.tries++;
      this.emitBars(symbol, sec, this.referenceBars(key, next, sec), true);
    }).catch(() => { st.tries++; }).finally(() => { st.busy = false; });
  },

  /**
   * Bars strictly older than `before` (unix seconds), newest 1500 of them, for a chart that is being scrolled
   * back. Served from what is already in memory when possible; otherwise two more pages are fetched from the
   * feed and kept for the next scroll. `more` says whether asking again with an earlier time can find anything.
   */
  async older(this: LiveHub, symbol: string, sec: number, before: number): Promise<{ bars: Bar[]; more: boolean; nextBefore?: number }> {
    const key = symbol + ":" + sec;
    if (sec < 60 || !(before > 0) || !INTERVALS.some((i) => i.sec === sec)) return { bars: [], more: false };
    if (!this.chartFrom.has(key) && feedState(symbol) !== "no") await this.ensureFeed(symbol, sec).catch(() => null);
    if (this.chartFrom.get(key) !== "feed" && this.markets.has(symbol)) {
      const tf = INTERVALS.find(i => i.sec === sec)?.tf;
      if (!tf) return { bars: [], more: false };
      // A fully observed page of this venue is already authoritative while the venue rate-limits requests.
      await loadRecord(key, sec);
      const saved = recordOf(key, "venue");
      if (saved && saved.by.has(before - sec)) {
        const local: Bar[] = [];
        for (let t = before - sec; local.length < 600; t -= sec) {
          const b = saved.by.get(t);
          if (!b) break;
          local.push(b as Bar);
        }
        if (local.length === 600) {
          local.reverse();
          return { bars: local, more: local[0].time > sec, nextBefore: local[0].time };
        }
      }
      const bars = await this.venuePage(symbol, tf, 600, true, before);
      const firstObserved = bars.findIndex(b => b.count > 0 || b.volume > 0 || b.high !== b.low);
      // Some venues return the initial quote for every bucket before the first fill.
      // An empty page may still have a genuine older trade. Keep its cursor without drawing an invented price.
      return { bars: firstObserved < 0 ? [] : bars.slice(firstObserved), more: bars.length === 600 && bars[0].time > sec,
        nextBefore: bars[0]?.time };
    }
    if (!this.chartRaw.get(key)?.length) await this.ensureFeed(symbol, sec).catch(() => null);
    const answer = () => {
      const deep = this.chartDeep.get(key);
      const raw = this.chartRaw.get(key) || [];
      const all = deep?.bars.length ? [...deep.bars.filter((b) => b.time < (raw[0]?.time ?? Infinity)), ...raw] : raw;
      let hi = all.length;
      { let lo = 0; while (lo < hi) { const mid = (lo + hi) >> 1; if (all[mid].time < before) lo = mid + 1; else hi = mid; } hi = lo; }
      return { bars: all.slice(Math.max(0, hi - 1500), hi), oldest: all[0]?.time ?? null, end: !!deep?.end, left: hi };
    };
    const got = answer();
    const used = this.chartDeep.get(key);
    if (used) used.used = Date.now();
    // Even a short local page can be drawn now. Fetch from its oldest candle on the next gesture.
    if (got.bars.length) return {
      bars: this.referenceBars(key, got.bars, sec, null, got.bars.at(-1)!.time).filter(b => b.time < before),
      more: got.left > 1500 || !got.end,
    };
    if (got.oldest === null) {
      if (!this.ready || this.markets.has(symbol)) throw new Error("Chart history still loading");
      return { bars: [], more: false };
    }
    if (before === got.oldest && got.end) return { bars: [], more: false };
    const expected = this.chartSeries.get(key);
    const row = this.markets.get(symbol);
    const page = await readTickingBefore(symbol, sec, before, 2, row?.mark ?? row?.mid);
    if (expected !== this.chartSeries.get(key) || (page && page.name !== expected)) throw new Error("History source changed");
    if (!page) return { bars: [], more: false };
    const bars = page.bars.filter(b => b.time < before);
    if (!bars.length && page.hasMore) throw new Error("History cursor did not advance");
    if (before === got.oldest && bars.length) {
      const deep = this.chartDeep.get(key) || { bars: [], end: false, used: 0 };
      const merged = [...bars, ...deep.bars.filter(b => b.time >= before)];
      deep.bars = merged.slice(-24_000);
      deep.end = !page.hasMore && merged.length <= 24_000;
      deep.used = Date.now();
      this.chartDeep.set(key, deep);
      if (this.chartDeep.size > 40) {
        const oldest = [...this.chartDeep.entries()].sort((a, b) => a[1].used - b[1].used)[0];
        if (oldest && oldest[0] !== key) this.chartDeep.delete(oldest[0]);
      }
    }
    return { bars, more: page.hasMore };
  },

  refreshCharts(this: LiveHub) {
    const watched = new Map<string, () => Promise<void>>();
    for (const { symbol, interval: sec } of this.listeners) {
      const key = symbol + ":" + sec;
      if (sec < 60 || watched.has(key)) continue;
      watched.set(key, async () => {
        if (this.chartFrom.get(key) === "trades") this.reconcileVenue(symbol, sec, true)?.catch(() => undefined);
        const before = this.chartRaw.get(key);
        const bars = await this.ensureFeed(symbol, sec);
        if (bars?.length && bars !== before && this.chartFrom.get(key) === "feed") this.emitBars(symbol, sec, this.referenceBars(key, bars, sec));
      });
    }
    this.chartRefresh.update(watched);
  },
};
