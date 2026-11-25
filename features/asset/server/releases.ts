/**
 * Releases: the official schedules, the published figures and the price around past releases, fetched and
 * cached here (worker only), then shaped into one payload for the Releases view and the chart markers.
 *
 * Every host fetched is a fixed, public endpoint: BLS, BEA, the Fed, FRED, Coinbase and Hyperliquid.
 */
import "server-only";
import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { ASSETS, INDICATORS, WINDOWS, mergeSchedule, parseBea, parseBlsIcs, parseFomc, parseFredCsv, printFor, reaction, summarize, type Asset, type Bar, type Moves, type Obs, type Past, type Release, type Split, type Stat, type Win } from "@/features/asset/model/releases";

export interface ReleasesPayload {
  updated: number;
  assets: typeof ASSETS;
  windows: readonly number[];
  indicators: {
    id: string; name: string; full: string; agency: string; tier: number;
    label: string | null; unit: string | null; digits: number; split: { up: string; down: string; flat?: string } | null;
    next: number | null;
    past: Past[];                                                    // newest first
    stats: Record<Asset, Record<Split, Partial<Record<Win, Stat>>>>;
  }[];
  schedule: Release[];          // the last 400 days and everything announced ahead, oldest first
  loading: number;              // past releases whose BTC reaction is still being fetched
  sources: string[];
}

const DIR = path.join(process.env.DATA_DIR || "/opt/everytick-terminal/data", "releases");
// the statistical agencies ask automated readers to identify themselves; anonymous clients are refused
const UA = "everytick/1.0 (+https://everytick.xyz)";
const HOUR = 3600_000;
const now = () => Math.floor(Date.now() / 1000);

interface State {
  schedule: { at: number; list: Release[] } | null;
  series: Map<string, { at: number; obs: Obs[] }>;
  hl: Map<string, { at: number; bars: Bar[] }>;            // "coin|sec"
  btc: Map<number, Moves | null>;                          // release time → BTC moves (null: no data for it)
  btcLoaded: boolean; btcBusy: boolean; btcDirty: boolean;
  refreshing: Promise<void> | null;
}
const fresh: State = { schedule: null, series: new Map(), hl: new Map(), btc: new Map(), btcLoaded: false, btcBusy: false, btcDirty: false, refreshing: null };
const S: State = (globalThis as unknown as { __etReleases?: State }).__etReleases ??= fresh;

async function get(url: string, init: RequestInit = {}): Promise<Response | null> {
  try {
    const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000), ...init, headers: { "user-agent": UA, ...(init.headers || {}) } });
    return r.ok ? r : null;
  } catch { return null; }
}
async function disk<T>(name: string): Promise<T | null> { try { return JSON.parse(await readFile(path.join(DIR, name), "utf8")) as T; } catch { return null; } }
async function keep(name: string, v: unknown) {
  try { await mkdir(DIR, { recursive: true }); const f = path.join(DIR, name); await writeFile(f + ".tmp", JSON.stringify(v)); await rename(f + ".tmp", f); } catch { /* memory only */ }
}

// ---- schedule: three publishers, merged. A source that fails keeps its last good entries. ----------------
async function loadSchedule() {
  if (S.schedule && Date.now() - S.schedule.at < 6 * HOUR) return;
  if (!S.schedule) { const saved = await disk<{ at: number; list: Release[] }>("schedule.json"); if (saved?.list?.length) S.schedule = { at: 0, list: saved.list }; }
  const [bls, bea, fed] = await Promise.all([
    get("https://www.bls.gov/schedule/news_release/bls.ics").then((r) => r?.text()).then((t) => (t ? parseBlsIcs(t) : null)).catch(() => null),
    get("https://apps.bea.gov/API/signup/release_dates.json").then((r) => r?.json()).then((j) => (j ? parseBea(j) : null)).catch(() => null),
    get("https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm").then((r) => r?.text()).then((t) => (t ? parseFomc(t) : null)).catch(() => null),
  ]);
  const old = S.schedule?.list || [];
  const agency = (id: string) => INDICATORS.find((i) => i.id === id)?.agency;
  const part = (got: Release[] | null, who: string) => (got && got.length ? got : old.filter((r) => agency(r.id) === who));
  const list = mergeSchedule(part(bls, "BLS"), part(bea, "BEA"), part(fed, "Fed"));
  if (!list.length) return;
  const complete = !!(bls?.length && bea?.length && fed?.length);
  // a partial refresh is retried in ten minutes instead of six hours
  S.schedule = { at: complete ? Date.now() : Date.now() - 6 * HOUR + 10 * 60_000, list };
  if (complete) void keep("schedule.json", S.schedule);
  else console.error("[releases] schedule partial: bls=" + (bls?.length ?? "x") + " bea=" + (bea?.length ?? "x") + " fed=" + (fed?.length ?? "x"));
}

// ---- published figures (FRED, as revised today) ---------------------------------------------------------
async function loadSeries() {
  const ids = [...new Set(INDICATORS.map((i) => i.series?.id).filter((x): x is string => !!x))];
  await Promise.all(ids.map(async (id) => {
    const cur = S.series.get(id);
    if (cur && Date.now() - cur.at < 6 * HOUR) return;
    const text = await get(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=2022-06-01`).then((r) => r?.text()).catch(() => null);
    const obs = text ? parseFredCsv(text) : [];
    if (obs.length) S.series.set(id, { at: Date.now(), obs });
    else if (cur) cur.at = Date.now() - 6 * HOUR + 10 * 60_000;
  }));
}

// ---- index perps: the whole retained history in one call per interval -----------------------------------
const HL: Record<"SPX" | "NDX", string> = { SPX: "xyz:SP500", NDX: "xyz:XYZ100" };
const HL_FRAMES: [number, string][] = [[900, "15m"], [1800, "30m"], [3600, "1h"]];
async function loadHl() {
  await Promise.all((Object.values(HL) as string[]).flatMap((coin) => HL_FRAMES.map(async ([sec, name]) => {
    const key = coin + "|" + sec, cur = S.hl.get(key);
    if (cur && Date.now() - cur.at < 30 * 60_000) return;
    const end = Date.now(), start = end - 5000 * sec * 1000;
    const rows = await get("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval: name, startTime: start, endTime: end } }) }).then((r) => r?.json()).catch(() => null) as { t: number; o: string; h: string; l: string; c: string }[] | null;
    if (!Array.isArray(rows) || !rows.length) return;
    const bars = rows.map((r) => ({ time: Math.floor(r.t / 1000), open: +r.o, high: +r.h, low: +r.l, close: +r.c })).filter((b) => b.open > 0 && b.close > 0).sort((a, b) => a.time - b.time);
    S.hl.set(key, { at: Date.now(), bars });
  })));
}
function indexMoves(asset: "SPX" | "NDX", time: number): Moves | undefined {
  const out: Moves = {};
  // finest bars first; coarser ones only fill windows the finer history no longer reaches
  for (const [sec] of HL_FRAMES) {
    const m = reaction(S.hl.get(HL[asset] + "|" + sec)?.bars || [], sec, time);
    if (m) for (const w of WINDOWS) if (out[w] == null && m[w] != null) out[w] = m[w];
  }
  return Object.keys(out).length ? out : undefined;
}

// ---- BTC: five-minute bars around each past release, fetched once and kept ------------------------------
async function btcWindow(time: number): Promise<Moves | null | undefined> {
  const iso = (t: number) => new Date(t * 1000).toISOString();
  const r = await get(`https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=300&start=${iso(time - 600)}&end=${iso(time + 4 * 3600 + 300)}`);
  if (!r) return undefined;                                  // not answered: try again later
  const rows = await r.json().catch(() => null) as number[][] | null;
  if (!Array.isArray(rows)) return undefined;
  const bars = rows.map((x) => ({ time: x[0], low: x[1], high: x[2], open: x[3], close: x[4] })).sort((a, b) => a.time - b.time);
  return reaction(bars, 300, time);
}
async function fillBtc(times: number[]) {
  if (!S.btcLoaded) {
    S.btcLoaded = true;
    const saved = await disk<[number, Moves | null][]>("btc.json");
    if (Array.isArray(saved)) for (const [t, m] of saved) S.btc.set(t, m);
  }
  if (S.btcBusy) return;
  // a release needs four hours of bars after it before its reaction is final
  const todo = times.filter((t) => !S.btc.has(t) && t < now() - 4 * 3600 - 600);
  if (!todo.length) return;
  S.btcBusy = true;
  void (async () => {
    try {
      let failed = 0;
      for (const t of todo.sort((a, b) => b - a)) {
        const m = await btcWindow(t);
        if (m === undefined) { if (++failed >= 5) break; } else { S.btc.set(t, m); S.btcDirty = true; }
        await new Promise((r) => setTimeout(r, 260));
      }
    } finally {
      S.btcBusy = false;
      if (S.btcDirty) { S.btcDirty = false; void keep("btc.json", [...S.btc.entries()]); }
    }
  })();
}

// ---- payload ------------------------------------------------------------------------------------------------
const PAST_DAYS = 760;         // how far back reactions are studied
function build(): ReleasesPayload {
  const t = now(), list = S.schedule?.list || [];
  const indicators = INDICATORS.map((ind) => {
    const mine = list.filter((r) => r.id === ind.id);
    const obs = ind.series ? S.series.get(ind.series.id)?.obs || [] : [];
    const past: Past[] = mine.filter((r) => r.time <= t && r.time > t - PAST_DAYS * 86_400).reverse().map((r) => {
      const p = printFor(ind, r.time, obs);
      const moves: Past["moves"] = {};
      const btc = S.btc.get(r.time); if (btc) moves.BTC = btc;
      const spx = indexMoves("SPX", r.time); if (spx) moves.SPX = spx;
      const ndx = indexMoves("NDX", r.time); if (ndx) moves.NDX = ndx;
      return { time: r.time, value: p.value, previous: p.previous, dir: p.dir, moves };
    });
    return {
      id: ind.id, name: ind.name, full: ind.full, agency: ind.agency, tier: ind.tier,
      label: ind.series?.label ?? null, unit: ind.series?.unit ?? null, digits: ind.series?.digits ?? 2, split: ind.split ?? null,
      next: mine.find((r) => r.time > t)?.time ?? null,
      past,
      stats: { BTC: summarize(past, "BTC"), SPX: summarize(past, "SPX"), NDX: summarize(past, "NDX") },
    };
  });
  const pastTimes = [...new Set(list.filter((r) => r.time <= t && r.time > t - PAST_DAYS * 86_400).map((r) => r.time))];
  return {
    updated: Date.now(), assets: ASSETS, windows: WINDOWS, indicators,
    schedule: list.filter((r) => r.time > t - 400 * 86_400),
    loading: pastTimes.filter((x) => !S.btc.has(x) && x < t - 4 * 3600 - 600).length,
    sources: ["Schedules: BLS, BEA, Federal Reserve", "Figures: FRED (as revised today)", ...ASSETS.map((a) => a.name + ": " + a.source)],
  };
}

/** Everything the Releases view needs. Refreshes sources in the background once it has something to show. */
export async function releases(): Promise<ReleasesPayload | null> {
  const refresh = () => (S.refreshing ??= (async () => {
    try {
      await Promise.all([loadSchedule(), loadSeries(), loadHl()]);
      const t = now();
      await fillBtc([...new Set((S.schedule?.list || []).filter((r) => r.time <= t && r.time > t - PAST_DAYS * 86_400).map((r) => r.time))]);
    } finally { S.refreshing = null; }
  })());
  if (!S.schedule?.list.length) await refresh(); else void refresh().catch(() => undefined);
  return S.schedule?.list.length ? build() : null;
}
