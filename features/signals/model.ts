/**
 * Signals: what changed, from every source we read, as one ranked list for one market.
 *
 * A trader should not have to scan a liquidation map, a whale table, a calendar, a news list and an options
 * board to learn that one of them just became important. Each source is turned into events here by a plain rule,
 * and the events are ranked together. Nothing is merged, estimated or invented: an event is one fact from one
 * source, said in one line, with the source's own time, and it points at the block that shows the rest.
 *
 * Pure. The block (features/signals/SignalsW.tsx) reads the sources with the hooks every screen uses.
 *
 * Rank = how much it matters now: each rule gives a weight from 0 to 1 (size against the market's own scale,
 * nearness in price or in time), and what has happened fades with a half-life of 20 minutes. Upcoming things do
 * not fade; they grow as they come nearer.
 */
export type SignalKind = "liq" | "whale" | "release" | "news" | "options" | "funding";
export interface Signal {
  id: string; kind: SignalKind; symbol: string | null;
  /** when it happened or will happen, ms */
  time: number;
  text: string;
  /** 0..1 before fading */
  weight: number;
  /** the block that shows the rest */
  block: "liq" | "whales" | "releases" | "news" | "options" | "funding";
  /** a price to show on the chart, when the event is at a level */
  price?: number;
  url?: string;
}

const usd = (n: number) => (n >= 1e9 ? "$" + (n / 1e9).toFixed(1) + "B" : n >= 1e6 ? "$" + (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? "$" + Math.round(n / 1e3) + "K" : "$" + Math.round(n));
const pct = (x: number) => (Math.abs(x) >= 10 ? Math.abs(x).toFixed(0) : Math.abs(x).toFixed(1)) + "%";
const clamp = (x: number) => Math.max(0, Math.min(1, x));
export function ago(ms: number): string { const m = Math.round(Math.abs(ms) / 60_000); return m < 1 ? "now" : m < 60 ? m + " min" : m < 1440 ? Math.round(m / 60) + " h" : Math.round(m / 1440) + " d"; }

/**
 * Liquidations: on each side of the mark, the positions whose estimated liquidation price is within `reach` of it,
 * taken together. One event per side. Weight: the dollars against `scale` (the market's tracked open interest) and
 * how near the nearest one is.
 */
export function liqSignals(symbol: string, positions: { side: "long" | "short"; notional: number; liq: number | null }[], mark: number | null, fmt: (p: number) => string, reach = 0.05): Signal[] {
  if (!mark || !(mark > 0)) return [];
  const scale = positions.reduce((n, p) => n + p.notional, 0) || 1;
  const out: Signal[] = [];
  for (const side of ["long", "short"] as const) {
    const near = positions.filter((p) => p.side === side && p.liq != null && p.liq > 0 && (side === "long" ? p.liq < mark && p.liq >= mark * (1 - reach) : p.liq > mark && p.liq <= mark * (1 + reach)));
    if (!near.length) continue;
    const dollars = near.reduce((n, p) => n + p.notional, 0);
    const nearest = side === "long" ? Math.max(...near.map((p) => p.liq!)) : Math.min(...near.map((p) => p.liq!));
    const dist = Math.abs(nearest - mark) / mark;
    out.push({
      id: "liq:" + symbol + ":" + side, kind: "liq", symbol, time: 0, block: "liq", price: nearest,
      text: `${usd(dollars)} of ${side}s liquidate within ${pct(reach * 100)} ${side === "long" ? "below" : "above"}; the nearest at ${fmt(nearest)} (${pct(dist * 100)} away)`,
      weight: clamp(0.25 + 0.45 * Math.min(1, dollars / scale / 0.25) + 0.3 * (1 - dist / reach)),
    });
  }
  return out;
}

/** Whales: what tracked accounts did in the last `window`, at or over `min` dollars. Weight: the size against ten times the threshold. */
export function whaleSignals(events: { id: string; time: number; kind: "open" | "close" | "add" | "reduce" | "flip"; short: string; symbol: string; side: "long" | "short"; notional: number; delta: number }[], now: number, min: number, window = 60 * 60_000): Signal[] {
  const verb = { open: "opened", close: "closed", add: "added to", reduce: "cut", flip: "flipped to" } as const;
  return events.filter((e) => now - e.time * (e.time < 1e12 ? 1000 : 1) <= window && Math.abs(e.kind === "open" || e.kind === "flip" ? e.notional : e.delta || e.notional) >= min).map((e) => {
    const size = Math.abs(e.kind === "open" || e.kind === "flip" || e.kind === "close" ? e.notional || e.delta : e.delta || e.notional);
    return {
      id: "whale:" + e.id, kind: "whale" as const, symbol: e.symbol, time: e.time * (e.time < 1e12 ? 1000 : 1), block: "whales" as const,
      text: `${e.short} ${verb[e.kind]} ${e.kind === "open" || e.kind === "flip" ? "a " + usd(size) + " " + e.side : "a " + e.side + " by " + usd(size)}`,
      weight: clamp(0.3 + 0.7 * Math.min(1, size / (min * 10))),
    };
  });
}

/** Releases: a figure due within a day, or out within the last hour. Weight: the agency's tier and how near it is. */
export function releaseSignals(indicators: { id: string; name: string; tier: number; next: number | null; past?: { time: number }[] }[], now: number): Signal[] {
  const out: Signal[] = [];
  for (const r of indicators) {
    const tier = clamp(1 - (Math.max(1, r.tier) - 1) * 0.3);
    if (r.next != null) {
      const at = r.next * 1000, until = at - now;
      if (until > 0 && until <= 24 * 3600_000) out.push({ id: "rel:" + r.id + ":" + r.next, kind: "release", symbol: null, time: at, block: "releases", text: `${r.name} is due`, weight: clamp(tier * (0.35 + 0.65 * (1 - until / (24 * 3600_000)) ** 3)) });
    }
    const last = r.past?.[0]?.time;
    if (last != null) { const since = now - last * 1000; if (since >= 0 && since <= 3600_000) out.push({ id: "rel:" + r.id + ":" + last, kind: "release", symbol: null, time: last * 1000, block: "releases", text: `${r.name} came out`, weight: tier }); }
  }
  return out;
}

/** News: headlines of the last `window`. All weigh the same; time ranks them. */
export function newsSignals(symbol: string, items: { title: string; source: string; time: number; url: string }[], now: number, window = 3 * 3600_000): Signal[] {
  return items.map((n) => ({ ...n, ms: n.time < 1e12 ? n.time * 1000 : n.time })).filter((n) => now - n.ms >= 0 && now - n.ms <= window)
    .map((n) => ({ id: "news:" + n.url, kind: "news" as const, symbol, time: n.ms, block: "news" as const, text: n.title + " · " + n.source, url: n.url, weight: 0.5 }));
}

/** Options: the mark within `reach` of a wall or of the gamma flip. Weight: nearness. */
export function optionSignals(symbol: string, levels: { callWall: number | null; putWall: number | null; flip: number | null } | null, mark: number | null, fmt: (p: number) => string, reach = 0.015): Signal[] {
  if (!levels || !mark || !(mark > 0)) return [];
  const named: [string, number | null][] = [["call wall", levels.callWall], ["put wall", levels.putWall], ["gamma flip", levels.flip]];
  const out: Signal[] = [];
  for (const [name, level] of named) {
    if (level == null || !(level > 0)) continue;
    const d = (mark - level) / level;
    if (Math.abs(d) > reach) continue;
    out.push({ id: "opt:" + symbol + ":" + name, kind: "options", symbol, time: 0, block: "options", price: level, text: `${pct(Math.abs(d) * 100)} ${d >= 0 ? "above" : "below"} the ${name} (${fmt(level)})`, weight: clamp(0.4 + 0.6 * (1 - Math.abs(d) / reach)) });
  }
  return out;
}

/**
 * Funding: a rate at or beyond `high`. The rate is in percent, as every screen prints it (0.0125 = 0.0125%), and
 * `high` is the level the ticket already calls high (0.01%).
 */
export function fundingSignals(symbol: string, rate: number | null | undefined, high = 0.01): Signal[] {
  if (rate == null || !Number.isFinite(rate) || Math.abs(rate) < high) return [];
  return [{ id: "fund:" + symbol, kind: "funding", symbol, time: 0, block: "funding", text: `Funding ${rate > 0 ? "+" : "−"}${Math.abs(rate).toFixed(4)}%: ${rate > 0 ? "longs pay shorts" : "shorts pay longs"}`, weight: clamp(0.3 + 0.5 * Math.min(1, Math.abs(rate) / (high * 5))) }];
}

/** How much a signal matters at `now`: its weight, faded if it is in the past (half-life 20 min). A standing fact (time 0) does not fade. */
export function score(s: Signal, now: number): number {
  if (!s.time || s.time >= now) return s.weight;
  return s.weight * 0.5 ** ((now - s.time) / (20 * 60_000));
}

/** One list: no event twice, the most important first, at most `limit`. */
export function rank(signals: Signal[], now: number, limit = 24): Signal[] {
  const seen = new Set<string>();
  return signals.filter((s) => (seen.has(s.id) ? false : (seen.add(s.id), true))).sort((a, b) => score(b, now) - score(a, now) || b.time - a.time).slice(0, limit);
}
