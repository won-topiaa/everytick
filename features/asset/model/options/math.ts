/**
 * Options positioning from a chain snapshot: gamma by strike, walls, gamma flip, max pain,
 * expected move, term structure and smile. Pure functions, shared by the server and the browser.
 *
 * Gamma convention: dealers are long calls and short puts, so call gamma counts positive and put
 * gamma negative. Exposure is in USD per 1% move of the underlying.
 */

export interface Contract {
  /** strike */
  k: number;
  /** years to expiry */
  t: number;
  /** expiry date, YYYY-MM-DD (UTC) */
  exp: string;
  call: boolean;
  /** open interest in units of the underlying (contracts × multiplier) */
  oi: number;
  /** implied volatility as a fraction */
  iv: number;
  /** forward / underlying price the venue quotes this expiry against */
  fwd: number;
}

export interface StrikeRow { k: number; call: number; put: number }
export interface ExpiryRow { exp: string; days: number; atmIv: number; oi: number; maxPain: number | null; move: number }
export interface Levels {
  spot: number;
  callWall: number | null;
  putWall: number | null;
  flip: number | null;
  netGex: number;
  /** strikes near spot, highest first; call ≥ 0, put ≤ 0 */
  strikes: StrikeRow[];
  /** net gamma if spot moved to s */
  profile: { s: number; g: number }[];
  expiries: ExpiryRow[];
  /** the expiry that headline numbers (max pain, move, smile, skew) refer to */
  major: string | null;
  maxPain: number | null;
  move: number;
  atmIv: number;
  rr25: number | null;
  pcOi: number | null;
  /** open interest notional in USD */
  oiUsd: number;
  smile: { k: number; iv: number }[];
  contracts: number;
}

export interface AnalyseOptions {
  /** skip contracts inside their last day: their gamma is a spike that says nothing about the coming days */
  minDays?: number;
  maxDays?: number;
  /** restrict gamma, walls and flip to one expiry (YYYY-MM-DD); headline expiry follows it */
  scope?: string | null;
  /** maximum rows in the strike ladder */
  rows?: number;
  profilePoints?: number;
}

const SQRT2PI = Math.sqrt(2 * Math.PI);

export function bsGamma(S: number, K: number, T: number, iv: number): number {
  if (!(T > 0) || !(iv > 0) || !(S > 0) || !(K > 0)) return 0;
  const v = iv * Math.sqrt(T);
  const d1 = (Math.log(S / K) + 0.5 * iv * iv * T) / v;
  return Math.exp(-0.5 * d1 * d1) / SQRT2PI / (S * v);
}

export function normCdf(x: number): number {
  // Abramowitz–Stegun 7.1.26, |error| < 1.5e-7
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

export function bsDelta(S: number, K: number, T: number, iv: number, call: boolean): number {
  if (!(T > 0) || !(iv > 0) || !(S > 0) || !(K > 0)) return 0;
  const d1 = (Math.log(S / K) + 0.5 * iv * iv * T) / (iv * Math.sqrt(T));
  return call ? normCdf(d1) : normCdf(d1) - 1;
}

/** dollar gamma per 1% move, signed by the dealer convention */
function dollarGamma(c: Contract, S: number): number {
  const g = bsGamma(S, c.k, c.t, c.iv) * c.oi * S * S * 0.01;
  return c.call ? g : -g;
}

export function niceStep(x: number): number {
  if (!(x > 0)) return 1;
  const e = Math.pow(10, Math.floor(Math.log10(x)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * e >= x - 1e-12) return m * e;
  return 10 * e;
}

export function maxPainOf(list: Contract[]): number | null {
  if (!list.length) return null;
  const ks = [...new Set(list.map((c) => c.k))].sort((a, b) => a - b);
  let best: number | null = null;
  let bestPain = Infinity;
  for (const x of ks) {
    let pain = 0;
    for (const c of list) pain += c.oi * (c.call ? Math.max(0, x - c.k) : Math.max(0, c.k - x));
    if (pain < bestPain) { bestPain = pain; best = x; }
  }
  return best;
}

function atmIvOf(list: Contract[]): number {
  if (!list.length) return 0;
  const f = list[0].fwd;
  let k = list[0].k;
  for (const c of list) if (Math.abs(c.k - f) < Math.abs(k - f)) k = c.k;
  const at = list.filter((c) => c.k === k);
  return at.reduce((s, c) => s + c.iv, 0) / at.length;
}

export function analyse(all: Contract[], spot: number, opts: AnalyseOptions = {}): Levels {
  const minDays = opts.minDays ?? 1;
  const maxDays = opts.maxDays ?? 90;
  const rowsMax = opts.rows ?? 24;
  const points = opts.profilePoints ?? 81;
  const live = all.filter((c) => c.oi > 0 && c.iv > 0 && c.t * 365 >= minDays && c.t * 365 <= maxDays && c.k > 0);

  // expiries
  const byExp = new Map<string, Contract[]>();
  for (const c of live) {
    const list = byExp.get(c.exp);
    if (list) list.push(c); else byExp.set(c.exp, [c]);
  }
  const expiries: ExpiryRow[] = [...byExp.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([exp, list]) => {
    const atmIv = atmIvOf(list);
    const t = list[0].t;
    return { exp, days: t * 365, atmIv, oi: list.reduce((s, c) => s + c.oi, 0), maxPain: maxPainOf(list), move: spot * atmIv * Math.sqrt(t) };
  });

  const scoped = opts.scope && byExp.has(opts.scope) ? byExp.get(opts.scope)! : live;
  // headline expiry: the scope, else the biggest open interest within 40 days
  let major: ExpiryRow | null = null;
  if (opts.scope && byExp.has(opts.scope)) major = expiries.find((e) => e.exp === opts.scope) || null;
  else {
    const near = expiries.filter((e) => e.days <= 40);
    const pool = near.length ? near : expiries.slice(0, 1);
    for (const e of pool) if (!major || e.oi > major.oi) major = e;
  }
  const move = major ? major.move : 0;

  // strike ladder (gamma at today's spot)
  const byK = new Map<number, { call: number; put: number }>();
  for (const c of scoped) {
    const g = dollarGamma(c, spot);
    const row = byK.get(c.k) || { call: 0, put: 0 };
    if (c.call) row.call += g; else row.put += g;
    byK.set(c.k, row);
  }
  const span = Math.max(move * 1.35, spot * 0.08);
  const lo = spot - span;
  const hi = spot + span;
  // one row per even step so rows sit evenly; the step is the listed strike spacing when it fits
  const inRange = [...byK.keys()].filter((k) => k >= lo && k <= hi).sort((a, b) => a - b);
  let spacing = Infinity;
  for (let i = 1; i < inRange.length; i++) spacing = Math.min(spacing, inRange[i] - inRange[i - 1]);
  const step = Math.max(Number.isFinite(spacing) ? spacing : 0, niceStep((hi - lo) / (rowsMax - 1)));
  const buckets = new Map<number, StrikeRow>();
  const first = Math.ceil(lo / step) * step;
  for (let k = first; k <= hi + 1e-9; k += step) { const key = +k.toFixed(10); buckets.set(key, { k: key, call: 0, put: 0 }); }
  for (const [k, v] of byK) {
    if (k < lo || k > hi) continue;
    const key = +(Math.round(k / step) * step).toFixed(10);
    const b = buckets.get(key) || { k: key, call: 0, put: 0 };
    b.call += v.call; b.put += v.put;
    buckets.set(key, b);
  }
  const ladder: StrikeRow[] = [...buckets.values()].sort((a, b) => b.k - a.k);

  // walls: biggest call gamma at or above spot, biggest put gamma at or below spot (unbucketed strikes)
  let callWall: number | null = null;
  let putWall: number | null = null;
  let cBest = 0;
  let pBest = 0;
  for (const [k, v] of byK) {
    if (k >= spot && v.call > cBest) { cBest = v.call; callWall = k; }
    if (k <= spot && -v.put > pBest) { pBest = -v.put; putWall = k; }
  }

  // net gamma profile and flip
  const profile: { s: number; g: number }[] = [];
  const pLo = spot * 0.85;
  const pHi = spot * 1.15;
  for (let i = 0; i < points; i++) {
    const s = pLo + ((pHi - pLo) * i) / (points - 1);
    let g = 0;
    for (const c of scoped) g += dollarGamma(c, s);
    profile.push({ s, g });
  }
  let flip: number | null = null;
  for (let i = 0; i + 1 < profile.length; i++) {
    const a = profile[i];
    const b = profile[i + 1];
    if (a.g === 0 || (a.g < 0) !== (b.g < 0)) {
      const x = a.g === b.g ? a.s : a.s - (a.g * (b.s - a.s)) / (b.g - a.g);
      if (flip == null || Math.abs(x - spot) < Math.abs(flip - spot)) flip = x;
    }
  }
  let netGex = 0;
  for (const c of scoped) netGex += dollarGamma(c, spot);

  // smile and skew on the headline expiry
  const mlist = major ? byExp.get(major.exp) || [] : [];
  const f = mlist[0]?.fwd ?? spot;
  const smile = mlist
    .filter((c) => ((c.call && c.k >= f) || (!c.call && c.k < f)) && c.k >= spot * 0.7 && c.k <= spot * 1.3)
    .map((c) => ({ k: c.k, iv: c.iv }))
    .sort((a, b) => a.k - b.k);
  let rr25: number | null = null;
  if (mlist.length && major) {
    const T = major.days / 365;
    const near = (call: boolean, target: number) => {
      let best: Contract | null = null;
      for (const c of mlist) if (c.call === call && (!best || Math.abs(bsDelta(f, c.k, T, c.iv, call) - target) < Math.abs(bsDelta(f, best.k, T, best.iv, call) - target))) best = c;
      return best;
    };
    const c25 = near(true, 0.25);
    const p25 = near(false, -0.25);
    if (c25 && p25) rr25 = c25.iv - p25.iv;
  }
  let coi = 0;
  let poi = 0;
  for (const c of live) { if (c.call) coi += c.oi; else poi += c.oi; }

  return {
    spot, callWall, putWall, flip, netGex, strikes: ladder, profile, expiries,
    major: major?.exp ?? null, maxPain: major?.maxPain ?? null, move, atmIv: major?.atmIv ?? 0,
    rr25, pcOi: coi > 0 ? poi / coi : null, oiUsd: (coi + poi) * spot, smile, contracts: scoped.length,
  };
}

/** Rescale every price in a result (an ETF chain read as its commodity, for example). */
export function scaleLevels(l: Levels, r: number): Levels {
  if (r === 1) return l;
  const m = (v: number | null) => (v == null ? null : v * r);
  return {
    ...l,
    spot: l.spot * r, callWall: m(l.callWall), putWall: m(l.putWall), flip: m(l.flip), maxPain: m(l.maxPain), move: l.move * r,
    strikes: l.strikes.map((s) => ({ ...s, k: s.k * r })),
    profile: l.profile.map((p) => ({ ...p, s: p.s * r })),
    expiries: l.expiries.map((e) => ({ ...e, maxPain: m(e.maxPain), move: e.move * r })),
    smile: l.smile.map((s) => ({ ...s, k: s.k * r })),
  };
}

const MON: Record<string, number> = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };

/** "BTC-25DEC26-104000-C", "XRP_USDC-27NOV26-1d2-P" → strike, expiry (08:00 UTC), side */
export function parseDeribit(name: string): { prefix: string; k: number; expiry: number; exp: string; call: boolean } | null {
  const parts = name.split("-");
  if (parts.length !== 4) return null;
  const m = /^(\d{1,2})([A-Z]{3})(\d{2})$/.exec(parts[1]);
  if (!m || MON[m[2]] == null) return null;
  const k = Number(parts[2].replace("d", "."));
  if (!(k > 0) || (parts[3] !== "C" && parts[3] !== "P")) return null;
  const expiry = Date.UTC(2000 + Number(m[3]), MON[m[2]], Number(m[1]), 8);
  return { prefix: parts[0], k, expiry, exp: new Date(expiry).toISOString().slice(0, 10), call: parts[3] === "C" };
}

/** OCC symbol "NVDA261113C00160000" → root, strike, expiry (close, ~21:00 UTC), side */
export function parseOcc(symbol: string): { root: string; k: number; expiry: number; exp: string; call: boolean } | null {
  const m = /^([A-Z]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(symbol);
  if (!m) return null;
  const expiry = Date.UTC(2000 + Number(m[2]), Number(m[3]) - 1, Number(m[4]), 21);
  return { root: m[1], k: Number(m[6]) / 1000, expiry, exp: new Date(expiry).toISOString().slice(0, 10), call: m[5] === "C" };
}

/** Wall-clock time in New York ("2026-11-06T15:59:59") → epoch ms. */
export function newYorkToUtc(local: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(local);
  if (!m) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const parts = Object.fromEntries(fmt.formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const asNy = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return guess + (guess - asNy);
}

/** US equity options session (regular hours, no holiday calendar). */
export function usOptionsOpen(now: number): boolean {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", weekday: "short", hour: "2-digit", minute: "2-digit" });
  const p = Object.fromEntries(fmt.formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  if (p.weekday === "Sat" || p.weekday === "Sun") return false;
  const mins = Number(p.hour) * 60 + Number(p.minute);
  return mins >= 9 * 60 + 30 && mins <= 16 * 60 + 15;
}
