import "server-only";
import { cover, type Bar } from "../../charts/server/bars";
import { feedState, feedStats, rechoose } from "../../charts/server/ticking";
import { chartFault, faultLine, frameName, repairFor, repairWait, type ChartFault } from "../../charts/model/charthealth";
import { recordStats } from "../../charts/server/barstore";
import { venueQueue } from "./livevenue";
import type { LiveHub } from "./live";

/**
 * Charts look after themselves.
 * The rules are features/charts/model/charthealth.ts (what a wrong chart is, what mends it). Here: which charts are checked, the
 * mending, and the account of it that /api/live/charthealth gives.
 * Methods of the live hub (features/perps/server/live.ts), kept in their own file; moved from it as written.
 */
/** the audit watches a chart for this long after a visitor was last handed it */
const SERVED_WATCH_MS = 10 * 60_000;
/** a fault that lasts this long has outlived the repairs: it is reported (deploy/everytick-watch.sh alerts on it) */
const FAULT_REPORT_S = 180;
/** the timeframe each round of the sweep opens: the minute chart every other round, the others in turn between */
const SWEEP_FRAMES = [60, 300, 60, 900, 60, 3600, 60, 14400, 60, 86400];


export const careMethods = {
  /** What a visitor would be answered now, built from what is in memory: nothing is read. */
  peek(this: LiveHub, symbol: string, sec: number): Bar[] {
    const from = this.chartFrom.get(symbol + ":" + sec);
    const row = this.markets.get(symbol);
    const raw = from === "feed" ? this.chartRaw.get(symbol + ":" + sec) || [] : from === "trades" ? this.bookFor(symbol, sec).slice() : [];
    const mark = row?.mark ?? row?.oracle ?? row?.mid ?? null;
    return from === "feed" ? this.referenceBars(symbol + ":" + sec, raw, sec, mark) : cover(raw, sec, mark);
  },

  /**
   * `current`: the chart's bars were just read, or someone is watching it (then they are refreshed every 2 s).
   * Only then do how far the feed's bars reach and how they sit against the mark say anything: a chart nobody has
   * asked for in eight minutes is eight minutes old by design, and is read again when it is next asked for.
   */
  checkChart(this: LiveHub, symbol: string, sec: number, current: boolean): ChartFault | null {
    const key = symbol + ":" + sec;
    const row = this.markets.get(symbol);
    if (this.chartFrom.get(key) === "trades" && this.venueFailedSince.has(key)) return "venue-history";
    return chartFault(this.peek(symbol, sec), {
      sec, now: Math.floor(Date.now() / 1000), continuous: true,
      src: this.chartFrom.get(key) || null, feed: feedState(symbol),
      feedNewest: current ? this.chartNewest.get(key) ?? null : null,
      mark: current ? row?.mark ?? row?.oracle ?? row?.mid ?? null : null,
    });
  },

  /** Mend one chart, and send whoever is looking the whole series when what they hold is not what is right now. */
  async repairChart(this: LiveHub, symbol: string, sec: number, fault: ChartFault) {
    const key = symbol + ":" + sec;
    if (fault === "venue-history") {
      this.reconcileVenue(symbol, sec, false)?.catch(() => undefined);
      return;
    }
    const how = repairFor(fault);
    const row = this.markets.get(symbol);
    this.chartMiss.delete(key);
    if (how === "rechoose") await rechoose(symbol, row?.mark ?? row?.mid ?? null).catch(() => null);
    if (how === "reload") { this.chartRaw.delete(key); this.chartSent.delete(key); }
    this.chartAt.set(key, 0);   // what is kept does not count as recent: the feed is read now
    // A repair waits for a source a few seconds, no longer: the readings of both sources take turns, and in the rush
    // after a restart a turn can be minutes away. The audit must not stand still behind one chart (it did, for
    // 278 s, and reported itself stopped); the reading goes on behind and the next pass sees its result.
    const soon = <T,>(job: Promise<T>, ms: number) => Promise.race([job.catch(() => null), new Promise<null>((ok) => setTimeout(() => ok(null), ms))]);
    const fed = await soon(this.ensureFeed(symbol, sec), 8000);
    if (fed?.length) {
      // takeFeed already sent the whole series if the source or the series changed; a reload sends it regardless
      if (how === "reload") this.emitBars(symbol, sec, this.referenceBars(key, fed, sec), true);
      return;
    }
    // the feed has nothing usable for this market now: the venue's own candles, the fallback the data system has
    await soon(this.ensureTrades(symbol, sec), 5000);
    // The reference read continues after its deadline and may win while venue history is loading.
    if (this.chartFrom.get(key) === "feed" && (this.chartAt.get(key) || 0) > 0) return;
    const book = this.bookFor(symbol, sec);
    if (!book.length) return;
    const was = this.chartFrom.get(key);
    this.chartFrom.set(key, "trades");
    this.chartNote.set(key, "venue candles");
    if (was !== "trades" || how === "reload") this.emitBars(symbol, sec, cover(book.slice(), sec, row?.mark ?? row?.oracle ?? row?.mid ?? null), true);
  },

  /**
   * Every 20 s: each chart someone is watching, each chart handed out in the last ten minutes, and each chart
   * with a fault still open. A fault is mended at once, then again after 20 s, 40 s … five minutes apart at most,
   * for as long as it lasts; at most six repairs in one pass, so a bad minute at the feed is not made worse.
   */
  async auditCharts(this: LiveHub) {
    if (this.audit.busy || !this.ready) return;
    this.audit.busy = true;
    try {
      const now = Date.now();
      const keys = new Map<string, { symbol: string; sec: number; watched: boolean }>();
      for (const [key, at] of this.chartServed) {
        if (now - at > SERVED_WATCH_MS) { this.chartServed.delete(key); continue; }
        const cut = key.lastIndexOf(":");
        keys.set(key, { symbol: key.slice(0, cut), sec: Number(key.slice(cut + 1)), watched: false });
      }
      for (const key of this.venueFailedSince.keys()) {
        const cut = key.lastIndexOf(":");
        keys.set(key, { symbol: key.slice(0, cut), sec: Number(key.slice(cut + 1)), watched: false });
      }
      for (const f of this.chartFaults.values()) keys.set(f.symbol + ":" + f.sec, { symbol: f.symbol, sec: f.sec, watched: false });
      for (const l of this.listeners) keys.set(l.symbol + ":" + l.interval, { symbol: l.symbol, sec: l.interval, watched: true });
      let checked = 0, repairs = 0;
      // Spend the bounded repair budget on currently visible charts before older background faults.
      const ordered = [...keys].sort(([, a], [, b]) => Number(b.watched) - Number(a.watched));
      for (const [key, { symbol, sec, watched }] of ordered) {
        const open = this.chartFaults.get(key);
        // sub-minute charts are built from the venue's prints as they arrive; a market that left the venue has no chart
        if (sec < 60 || !this.markets.has(symbol)) { this.chartFaults.delete(key); continue; }
        if (!this.chartFrom.has(key)) continue;   // never answered: nothing has been handed out to check
        checked++;
        const healed = () => {
          if (!open) return;
          this.chartFaults.delete(key); this.audit.healed++;
          console.log("[charts] " + symbol + " " + frameName(sec) + " is right again after " + Math.round((now - open.since) / 1000) + " s and " + open.repairs + " repair(s)");
        };
        // a fault found on bars that were current stays open until a repair has read them again: unwatched, they
        // would simply age, and the checks that need current bars would pass by not being made
        let fault = open && !watched ? open.fault : this.checkChart(symbol, sec, watched);
        if (!fault) { healed(); continue; }
        const f = open || { symbol, sec, fault, since: now, repairs: 0, repairedAt: 0 };
        f.fault = fault;
        this.chartFaults.set(key, f);
        if (repairs >= 6 || now - f.repairedAt < repairWait(f.repairs)) continue;
        if (!f.repairs) console.warn("[charts] " + symbol + " " + frameName(sec) + " " + faultLine({ ...f, forSec: 0 }).split(" ").slice(2).join(" ") + ": mending");
        f.repairs++; f.repairedAt = now; repairs++;
        await this.repairChart(symbol, sec, fault).catch(() => undefined);
        fault = this.checkChart(symbol, sec, true);
        if (!fault) healed(); else f.fault = fault;
      }
      this.audit.at = Date.now(); this.audit.checked = checked;
    } finally { this.audit.busy = false; }
  },

  /**
   * One market's 1-minute chart, opened the way a visitor's request opens it, then checked. Called every few
   * seconds, market after market in order of volume, round and round: a chart that would come out wrong is found
   * (and from then on mended by auditCharts) without anyone having to open it first.
   */
  async sweepOne(this: LiveHub) {
    if (!this.ready) return;
    const a = this.audit;
    // Every other round is the minute chart; the rounds between take the other timeframes in turn, so each chart
    // of each market is opened, mended, filled and written to our record without a visitor ever asking for it.
    if (!a.sweep.length) { a.sweep = this.list().map((m) => m.symbol); a.sweepFrame = a.sweepStarted ? a.sweepFrame + 1 : 0; a.sweepStarted = Date.now(); a.swept = 0; }
    const symbol = a.sweep.shift();
    if (!symbol) return;
    const sec = SWEEP_FRAMES[a.sweepFrame % SWEEP_FRAMES.length];
    const key = symbol + ":" + sec;
    let watched = false;
    for (const l of this.listeners) if (l.symbol === symbol && l.interval === sec) { watched = true; break; }
    // a watched chart is checked every 20 s already
    if (!watched && this.markets.has(symbol)) {
      await this.candles(symbol, sec, false, false).catch(() => []);
      const fault = this.checkChart(symbol, sec, true);
      if (fault && !this.chartFaults.has(key)) this.chartFaults.set(key, { symbol, sec, fault, since: Date.now(), repairs: 0, repairedAt: 0 });
    }
    a.swept++;
    if (!a.sweep.length) a.sweepDone = Date.now();
  },

  /** The account of all this, for /api/live/charthealth. `ok` is what the watchdog alerts on. */
  chartHealth(this: LiveHub) {
    const now = Date.now();
    const faults = [...this.chartFaults.values()]
      .map((f) => ({ symbol: f.symbol, sec: f.sec, fault: f.fault, forSec: Math.round((now - f.since) / 1000), repairs: f.repairs }))
      .sort((x, y) => y.forSec - x.forSec);
    const lasting = faults.filter((f) => f.forSec >= FAULT_REPORT_S);
    const upS = this.audit.startedAt ? Math.round((now - this.audit.startedAt) / 1000) : 0;
    const auditAgeS = this.audit.at ? Math.round((now - this.audit.at) / 1000) : null;
    // the audit itself must be alive: silence from a check that has stopped is not health (it gets three minutes to start)
    const stopped = upS > 180 && (auditAgeS == null || auditAgeS > 120);
    let watching = 0;
    for (const l of this.listeners) if (l.interval >= 60) watching++;
    return {
      ok: !stopped && !lasting.length,
      summary: stopped ? "the chart audit has not run for " + (auditAgeS ?? upS) + " s" : lasting.slice(0, 4).map(faultLine).join("; ") + (lasting.length > 4 ? "; and " + (lasting.length - 4) + " more" : ""),
      upS, auditAgeS, checked: this.audit.checked, watching, healed: this.audit.healed, mended: this.audit.mended,
      faults: faults.slice(0, 40),
      sweep: { of: this.markets.size, frame: frameName(SWEEP_FRAMES[this.audit.sweepFrame % SWEEP_FRAMES.length]), done: this.audit.swept, lastFullS: this.audit.sweepDone ? Math.round((now - this.audit.sweepDone) / 1000) : null },
      feed: feedStats(),
      record: recordStats(),
      venue: { ...venueQueue(), seeding: this.seeding.size, pending: this.venueChecking.size, unavailable: this.venueFailedSince.size, reconciliation: this.venueRepairs },
    };
  },
};
