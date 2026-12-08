/**
 * A trader's record, read for Scout: the venue's fills for a wallet (public chain data, by address) turned into
 * trips (features/scout/model/record.ts), kept a minute per wallet. Nothing is stored: asked again, it is read again.
 */
import { live } from "../../perps/server/live";
import { ROLE, WEB_URL } from "../../../lib/server/role";
import { egressFetch } from "../../../lib/server/egress";
import { cutWords, recordOf, tripsOf, weekOf, weekWords, whatIfStop, type Bar4, type RawFill, type Trip, type WhatIf } from "@/features/scout/model/record";
import { systemFor } from "@/features/scout/model/harness";
import { complete } from "@/features/scout/server/llm";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const PAGES = 10, KEEP_MS = 60_000, MAX_KEPT = 400, BUDGET_MS = 25_000;
const kept = new Map<string, { at: number; trips: Promise<Trip[]> }>();

async function fillsOf(authority: string): Promise<RawFill[]> {
  const api = (process.env.DATA_API_URL || "").replace(/\/$/, "");
  if (!api) throw new Error("no venue api");
  const out: RawFill[] = [], began = Date.now();
  let cursor = "";
  for (let page = 0; page < PAGES; page++) {
    // The venue allows an address a few requests a second, and our charts use that allowance too: a refusal is waited
    // out (it says for how long) and asked again. Past the time we give a record, what was read so far is the record.
    let r: Response | null = null;
    for (let tries = 0; tries < 5; tries++) {
      r = await egressFetch(api + "/v1/trader/" + authority + "/trades-history?limit=100" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""), { lane: "bg", timeoutMs: 8000 });
      if (r.status !== 429) break;
      await new Promise((ok) => setTimeout(ok, Math.min(5000, (Number(r!.headers.get("retry-after")) || 2) * 1000) + tries * 250));
    }
    if (!r || r.status === 404) break;
    if (!r.ok) { if (out.length) break; throw new Error("venue " + r.status); }
    if (Date.now() - began > BUDGET_MS && out.length) break;
    const j = await r.json() as { data?: Record<string, unknown>[]; hasMore?: boolean; nextCursor?: string };
    for (const row of j.data || []) {
      const time = Math.floor(Date.parse(String(row.timestamp)) / 1000), price = Number(row.price), before = Number(row.baseLotsBefore), after = Number(row.baseLotsAfter);
      if (!Number.isFinite(time) || !Number.isFinite(price) || !Number.isFinite(before) || !Number.isFinite(after)) continue;
      out.push({ time, market: String(row.marketSymbol || ""), sub: Number(row.subaccountIndex) || 0, price, before, after, pnl: Number(row.realizedPnl) || 0, fee: Number(row.fees) || 0, maker: row.liquidity === "maker", type: String(row.tradeType || row.instructionType || "") });
    }
    if (!j.hasMore || !j.nextCursor) break;
    cursor = String(j.nextCursor);
  }
  return out;
}

/** The wallet's trips, oldest first (its last thousand fills). Shared for a minute; a failed read is not kept. */
export function tripsFor(authority: string): Promise<Trip[]> {
  if (!ADDRESS.test(authority)) return Promise.resolve([]);
  const has = kept.get(authority);
  if (has && Date.now() - has.at < KEEP_MS) return has.trips;
  const trips = fillsOf(authority).then(tripsOf);
  kept.set(authority, { at: Date.now(), trips });
  trips.catch((e) => { console.warn("record: could not read fills:", String((e as Error)?.message || e).slice(0, 80)); if (kept.get(authority)?.trips === trips) kept.delete(authority); });
  if (kept.size > MAX_KEPT) for (const k of kept.keys()) { kept.delete(k); if (kept.size <= MAX_KEPT / 2) break; }
  return trips;
}

const FRAMES = [60, 300, 900, 3600, 14400, 86400];
/** A stop tested on the wallet's own trips, against our own bars: the finest frame whose record reaches back to each trip. */
export async function whatIfFor(authority: string, stopPct: number, max = 200): Promise<WhatIf> {
  const trips = (await tripsFor(authority)).filter((t) => t.close != null).slice(-max);
  const hub = ROLE !== "worker" ? live() : null;
  const readCandles = async (market: string, sec: number): Promise<{ time: number; high: number; low: number }[]> => {
    if (hub) return hub.candles(market, sec).catch(() => []);
    const r = await fetch(WEB_URL + "/api/live/candles?rows=1&symbol=" + encodeURIComponent(market) + "&interval=" + sec, { cache: "no-store", signal: AbortSignal.timeout(4500) }).catch(() => null);
    if (!r?.ok) return [];
    const j = (await r.json().catch(() => null)) as { candles?: { time: number; high: number; low: number }[] } | null;
    return Array.isArray(j?.candles) ? j.candles : [];
  };
  const bars = new Map<string, Bar4[]>();
  // only the frames a trip can use are read: from the finest, stop at the first that covers the oldest trip of that market
  const oldest = new Map<string, number>();
  for (const t of trips) oldest.set(t.market, Math.min(oldest.get(t.market) ?? Infinity, t.open));
  await Promise.all([...oldest].slice(0, 30).map(async ([market, since]) => {
    for (const sec of FRAMES) {
      const rows = await Promise.race([readCandles(market, sec), new Promise<never[]>((ok) => setTimeout(() => ok([]), 5000))]);
      const b = rows.map((r) => ({ t: r.time, h: r.high, l: r.low }));
      if (b.length) bars.set(market + ":" + sec, b);
      if (b.length && b[0].t <= since) break;
    }
  }));
  return whatIfStop(trips, (t) => {
    for (const sec of FRAMES) { const b = bars.get(t.market + ":" + sec); if (b && b[0].t <= t.open) return b.filter((x) => x.t + sec > t.open && x.t <= t.close!); }
    return null;
  }, stopPct);
}

const weeks = new Map<string, { at: number; text: string; facts: string[] }>();
/**
 * The week's review: the counts (always), and Scout's three sentences about them when the model answers. Kept ten
 * minutes a wallet and language. Without the model, or with too few trades, the counts are the review.
 */
export async function weekFor(authority: string, lang: "en" | "ko"): Promise<{ facts: string[]; text: string; trades: number }> {
  const trips = await tripsFor(authority), now = Math.floor(Date.now() / 1000), facts = weekWords(trips, now), w = weekOf(trips, now), key = authority + ":" + lang;
  const has = weeks.get(key);
  if (has && Date.now() - has.at < 600_000 && has.facts.join() === facts.join()) return { facts, text: has.text, trades: w.week.n };
  let text = "";
  if (w.week.n >= 5) {
    const r = recordOf(trips);
    const given = ["Language: " + (lang === "ko" ? "Korean" : "English"), "Last seven days: " + cutWords(w.week), "Before them: " + cutWords(w.before),
      w.bestMarket ? "Best market this week: " + w.bestMarket.key + ", " + cutWords(w.bestMarket) : "", w.worstMarket ? "Worst market this week: " + w.worstMarket.key + ", " + cutWords(w.worstMarket) : "",
      "This week, opened within 10 minutes of a loss: " + cutWords(w.soon), "All time, opened within 10 minutes of a loss: " + cutWords(r.afterLoss.soon) + "; other trades: " + cutWords(r.afterLoss.rest),
      "All time, at twice the usual size or more: " + cutWords(r.bySize.big) + "; at the usual size: " + cutWords(r.bySize.usual),
      "All time, by hour (UTC): " + r.byHour.map((c) => c.key + " " + cutWords(c)).join(" | ")].filter(Boolean).join("\n");
    text = ((await complete(systemFor("record"), given, 300, 15_000)) || "").trim().replace(/\s+/g, " ");
  }
  if (weeks.size > 500) weeks.clear();
  weeks.set(key, { at: Date.now(), text, facts });
  return { facts, text, trades: w.week.n };
}
