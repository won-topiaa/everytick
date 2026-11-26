/**
 * The liquidation map of every market, now and through time (features/perps/model/liqmap.ts).
 *
 * Positions come from two readings that already run: every Phoenix trader account that holds collateral
 * (features/perps/server/whales.ts, all sizes) and every open Jupiter Perps position (features/perps/server/jupliq.ts).
 * Every half minute the maps are rebuilt; every five minutes they are written to the history file; a position
 * that is gone at a price past its level is written down as taken to be liquidated.
 */
import "server-only";
import { shared } from "@/lib/server/shared";
import { ROLE, WORKER_URL } from "@/lib/server/role";
import { ensureLiveMarkets, liveMarkets } from "./marketlist";
import { whales } from "./whales";
import { jupLiq } from "./jupliq";
import { forcedBetween, held as heldInStore, mapAt, mapsBetween, putForced, putMaps, thinHistory } from "./liqstore";
import { buildMap, forcedCloses, within, type Forced, type Held, type LiqLevel, type LiqMap, type LiqVenue } from "@/features/perps/model/liqmap";

const PASS_SEC = 30, SNAP_SEC = 300, RANGE_SEC = 360;
const ON = process.env.LIQ_MAP !== "off";

export class LiqMaps {
  maps = new Map<string, LiqMap>();
  heldNow: Held[] = [];
  /** each market's mark, sampled every five seconds for the last six minutes: how far it went between readings */
  marks = new Map<string, { t: number; p: number }[]>();
  recent: Forced[] = [];
  started = false;
  lastSnap = 0; lastThin = 0; builtAt = 0; startedAt = Date.now();

  start() {
    if (this.started || !ON || ROLE === "web") return;
    this.started = true;
    whales(); jupLiq();
    void ensureLiveMarkets();
    try { this.recent = forcedBetween(null, Date.now() / 1000 - 7 * 86_400, Date.now() / 1000 + 60, 100); } catch { /* a first run */ }
    setInterval(() => this.sample(), 5000).unref?.();
    const loop = () => { try { this.pass(); } catch { /* next pass */ } setTimeout(loop, PASS_SEC * 1000).unref?.(); };
    setTimeout(loop, 40_000).unref?.();
  }

  sample() {
    const now = Date.now() / 1000;
    for (const m of liveMarkets()) {
      const p = m.mark ?? m.mid ?? null;
      if (!(p && p > 0)) continue;
      const list = this.marks.get(m.symbol) || [];
      list.push({ t: now, p });
      while (list.length && list[0].t < now - RANGE_SEC) list.shift();
      this.marks.set(m.symbol, list);
    }
  }
  range(symbol: string) {
    const list = this.marks.get(symbol);
    if (!list?.length) return null;
    let lo = Infinity, hi = 0;
    for (const x of list) { if (x.p < lo) lo = x.p; if (x.p > hi) hi = x.p; }
    return { lo, hi };
  }

  pass() {
    const now = Math.floor(Date.now() / 1000);
    const held: Held[] = [];
    for (const p of whales().levels()) held.push({ ...p, venue: "phoenix" });
    for (const p of jupLiq().open) held.push({ key: p.key, venue: "jupiter", symbol: p.symbol, side: p.side, notional: p.notional, liq: p.liq, trader: p.owner });
    // a close past its level, per venue, and only when that venue's reading is whole (not a start, not an outage)
    const fresh: Forced[] = [];
    for (const venue of ["phoenix", "jupiter"] as LiqVenue[]) {
      const before = this.heldNow.filter((h) => h.venue === venue), after = held.filter((h) => h.venue === venue);
      if (!before.length || after.length < before.length * 0.5) continue;
      fresh.push(...forcedCloses(before, new Map(after.map((h) => [h.key, h.notional])), (s) => this.range(s), now));
    }
    if (fresh.length) { try { putForced(fresh); } catch { /* kept in memory below */ } this.recent = [...fresh, ...this.recent].slice(0, 200); }
    this.heldNow = held;

    const bySymbol = new Map<string, LiqLevel[]>();
    for (const h of held) { const l = bySymbol.get(h.symbol) || []; l.push(h); bySymbol.set(h.symbol, l); }
    const maps = new Map<string, LiqMap>();
    for (const m of liveMarkets()) {
      const mark = m.mark ?? m.mid ?? null, levels = bySymbol.get(m.symbol);
      if (!levels?.length || !(mark && mark > 0)) continue;
      maps.set(m.symbol, buildMap(m.symbol, now, mark, levels));
    }
    this.maps = maps; this.builtAt = Date.now();

    const slot = Math.floor(now / SNAP_SEC) * SNAP_SEC;
    if (slot > this.lastSnap && maps.size) {
      // not before both readings have come in once: a first map with one venue missing would read as a collapse.
      // (Ten minutes without Jupiter's and Phoenix's is kept alone: a venue that is away must not stop the other's history.)
      const ready = whales().warm && (!jupLiq().status().on || jupLiq().followedAt > 0 || Date.now() - this.startedAt > 600_000);
      if (ready) { try { putMaps([...maps.values()].map((x) => ({ ...x, time: slot }))); this.lastSnap = slot; } catch { /* next slot */ } }
    }
    if (Date.now() - this.lastThin > 86_400_000) { this.lastThin = Date.now(); try { thinHistory(now); } catch { /* tomorrow */ } }
  }

  /** what a venue's reading covers, said beside the map */
  coverage(symbol: string) {
    const m = liveMarkets().find((x) => x.symbol === symbol);
    const w = whales(), j = jupLiq().status();
    const oiUsd = m && m.openInterest != null && m.mark ? m.openInterest * m.mark : null;
    return { phoenix: { oiUsd, accounts: w.candidates.size + w.smallKeys.length, funded: w.accounts.funded, chain: w.chainOk }, jupiter: { on: j.on, open: j.open, foundAt: j.foundAt, followedAt: j.followedAt, error: j.error } };
  }

  view(symbol: string, at: number | null) {
    const now = this.maps.get(symbol) || null;
    const map = at != null ? mapAt(symbol, at) : now;
    const store = (() => { try { return heldInStore(symbol); } catch { return { from: null, maps: 0 }; } })();
    return { symbol, at, map, live: at == null, markNow: now?.mark ?? null, coverage: this.coverage(symbol), history: store,
      forced: this.recent.filter((f) => f.symbol === symbol).slice(0, 30), updated: this.builtAt };
  }

  /** how much sat within 2, 5 and 10% of the mark through a stretch of time: the map's history as lines */
  series(symbol: string, from: number, to: number) {
    const rows = mapsBetween(symbol, from, to, 400);
    return rows.map((m) => {
      const a = within(m, 0.02), b = within(m, 0.05), c = within(m, 0.1);
      let longUsd = 0, shortUsd = 0;
      for (const v of Object.values(m.venues)) { longUsd += v.longUsd; shortUsd += v.shortUsd; }
      return { time: m.time, mark: m.mark, long2: a.longs, long5: b.longs, long10: c.longs, short2: a.shorts, short5: b.shorts, short10: c.shorts, longUsd, shortUsd };
    });
  }

  /** a few sentences for Scout and the agents: the map now, and against an hour and a day ago when history holds them */
  describe(symbol: string): string {
    return describeLiqMap(symbol, this.maps.get(symbol) || null, this.recent);
  }
}

export function describeLiqMap(symbol: string, m: LiqMap | null, recent: readonly Forced[]): string {
  const usd = (n: number) => (n >= 1e6 ? "$" + (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? "$" + Math.round(n / 1e3) + "k" : "$" + Math.round(n));
  if (!m) return symbol + ": no open positions with a liquidation level are being read right now.";
  const parts: string[] = [];
  const v = Object.entries(m.venues).map(([name, x]) => `${name === "phoenix" ? "Phoenix" : "Jupiter Perps"} ${usd(x.longUsd)} long and ${usd(x.shortUsd)} short in ${x.positions} positions`);
  parts.push(`${symbol} liquidation map at ${m.mark}: ${v.join("; ")}.`);
  for (const pct of [0.02, 0.05, 0.1]) { const w = within(m, pct); parts.push(`Within ${pct * 100}%: ${usd(w.longs)} of longs are liquidated on the way down, ${usd(w.shorts)} of shorts on the way up.`); }
  for (const [label, ago] of [["An hour ago", 3600], ["A day ago", 86_400]] as const) {
    let old: LiqMap | null = null;
    try { old = mapAt(symbol, m.time - ago); } catch { old = null; }
    if (!old || m.time - old.time > ago * 1.5) continue;
    const w = within(old, 0.05);
    parts.push(`${label} (mark ${old.mark}): ${usd(w.longs)} of longs and ${usd(w.shorts)} of shorts sat within 5%.`);
  }
  const f = recent.filter((x) => x.symbol === symbol && x.time > m.time - 86_400);
  if (f.length) parts.push(`Taken as liquidated in the last day (inferred: a position gone at a price past its level): ${f.length} position${f.length === 1 ? "" : "s"}, ${usd(f.reduce((k, x) => k + x.notional, 0))}.`);
  parts.push("Levels are estimates from each account's collateral; Jupiter's follow its own rule and were checked against its API.");
  return parts.join(" ");
}

export function liqMaps(): LiqMaps {
  const l = shared("liqMaps", () => new LiqMaps());
  l.start();
  return l;
}

export async function liqDescribe(symbol: string): Promise<string> {
  if (ROLE !== "web") return liqMaps().describe(symbol);
  try {
    const r = await fetch(WORKER_URL + "/api/whales/map?symbol=" + encodeURIComponent(symbol), { cache: "no-store", signal: AbortSignal.timeout(2500) });
    if (!r.ok) return symbol + ": liquidation map is temporarily unavailable.";
    const j = (await r.json()) as { map?: LiqMap | null; forced?: Forced[] };
    return describeLiqMap(symbol, j.map || null, j.forced || []);
  } catch {
    return symbol + ": liquidation map is temporarily unavailable.";
  }
}
