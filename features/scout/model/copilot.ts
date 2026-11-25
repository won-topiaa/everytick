/**
 * Scout's copilot: the checks run on an order while it is being filled in, before the button is pressed.
 *
 * Deterministic and local. Every rule reads only what the ticket already holds (the draft, the market, the trader's
 * account estimate) and two reads the browser keeps (the last day's range, the whales' liquidation prices), so a
 * warning appears in the same frame as the keystroke that caused it: no round trip to a server, no model to wait
 * for. Each warning says what is wrong in numbers and, when there is one, the change that fixes it. A fix only
 * changes a field of the ticket; the wallet still signs the order.
 *
 * At most two warnings show, the gravest first: a ticket full of notes is a ticket nobody reads.
 */

export type Side = "long" | "short";
export type FixAction = { kind: "sl"; price: number } | { kind: "leverage"; value: number } | { kind: "size"; factor: number };
/** `at`: the price the warning is about, with a few words for the chart's line there */
export interface Warning { id: RuleId; grave: boolean; text: string; fix?: { label: string; action: FixAction }; at?: { price: number; label: string } }
export type RuleId = "stop-past-liq" | "liq-in-range" | "cluster" | "no-stop" | "impact" | "funding";
export const RULES: Record<RuleId, string> = {
  "stop-past-liq": "Stop beyond liquidation",
  "liq-in-range": "Liquidation inside the last day's range",
  cluster: "Liquidations piled near your stop",
  "no-stop": "High leverage with no stop",
  impact: "Size moves the book",
  funding: "Your side pays high funding",
};

export interface Draft {
  side: Side;
  /** expected entry: the limit price, else the book-walked fill, else the mark */
  entry: number | null;
  /** size in the asset's units */
  base: number;
  leverage: number;
  margin: "cross" | "isolated";
  /** stop-loss price when one is set */
  stop: number | null;
  reduceOnly: boolean;
  /** the ticket's liquidation estimate; null when it has none (no wallet): an isolated estimate is made here */
  liq: number | null;
  /** book impact of a market order, as a fraction; null for resting orders */
  impact: number | null;
}
export interface MarketIn { symbol: string; dp: number; maintenance: number; maxLeverage: number; /** percent per funding interval */ funding: number | null; fundingSec: number }
export interface Context {
  /** the last 24 hours' low and high */
  day?: { low: number; high: number } | null;
  /** liquidation prices of other accounts on this market (the whales block's) */
  liqs?: { price: number; usd: number; side: Side }[];
}

const dirOf = (s: Side) => (s === "long" ? 1 : -1);
export const fmt = (n: number, dp: number) => { const d = Math.max(0, Math.min(20, Math.floor(dp) || 0)); return n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }); };
const pct = (f: number) => (Math.abs(f) * 100 < 1 ? (Math.abs(f) * 100).toFixed(2) : (Math.abs(f) * 100).toFixed(1)) + "%";
const money = (n: number) => (n >= 1e6 ? "$" + (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? "$" + Math.round(n / 1e3) + "k" : "$" + n.toFixed(n < 10 ? 2 : 0));

/** Where an isolated position at this leverage is liquidated: the margin (1/L) less the maintenance share, away from entry. */
export function isolatedLiq(entry: number, side: Side, leverage: number, maintenance: number): number | null {
  const room = 1 / Math.max(1, leverage) - maintenance;
  return room > 0 ? entry * (1 - dirOf(side) * room) : null;
}

/** Liquidation prices of one side grouped into bands of `band` (fraction of price): the total and its weighted price. */
export function clusters(liqs: { price: number; usd: number; side: Side }[], side: Side, band = 0.003): { price: number; usd: number }[] {
  const mine = liqs.filter((l) => l.side === side && l.price > 0 && l.usd > 0).sort((a, b) => a.price - b.price);
  const out: { price: number; usd: number; w: number }[] = [];
  for (const l of mine) {
    const last = out[out.length - 1];
    if (last && (l.price - last.price) / last.price <= band) { last.w += l.price * l.usd; last.usd += l.usd; last.price = last.w / last.usd; }
    else out.push({ price: l.price, usd: l.usd, w: l.price * l.usd });
  }
  return out.map(({ price, usd }) => ({ price, usd }));
}

/** The highest whole leverage whose isolated liquidation lies at least `distance` (fraction) from entry, or null. */
export function leverageFor(distance: number, maintenance: number, max: number): number | null {
  const l = Math.floor(1 / (distance + maintenance));
  return l >= 1 ? Math.min(l, max) : null;
}

export const CLUSTER_MIN_USD = 250_000;
export const NO_STOP_LEVERAGE = 10;
export const IMPACT_MAX = 0.005;
/** funding a side pays that is worth a line: 0.005% an hour is about 44% a year */
export const FUNDING_HIGH_PER_HOUR = 0.005;

export function check(d: Draft, m: MarketIn, c: Context = {}): Warning[] {
  const out: Warning[] = [];
  const entry = d.entry;
  if (!entry || !(entry > 0) || !(d.base > 0) || d.reduceOnly) return out;
  const dir = dirOf(d.side), dp = m.dp;
  const liq = d.liq ?? isolatedLiq(entry, d.side, d.leverage, m.maintenance);
  const est = d.liq == null ? "≈ " : "";
  const toLiq = liq != null ? (entry - liq) * dir / entry : null; // fraction of entry to liquidation, positive
  const stop = d.stop && d.stop > 0 ? d.stop : null;

  // 1. a stop past the liquidation price never fires: the position is closed by the venue first
  if (stop && liq != null && (stop - liq) * dir <= 0) {
    const inside = liq + (entry - liq) * 0.25; // a quarter of the way back from liquidation toward entry
    out.push({ id: "stop-past-liq", grave: true, text: `Your stop at ${fmt(stop, dp)} is beyond liquidation at ${est}${fmt(liq, dp)}: the position is liquidated before the stop fires.`, fix: { label: "Stop at " + fmt(inside, dp), action: { kind: "sl", price: Number(inside.toFixed(dp)) } }, at: { price: liq, label: "Liquidation, before your stop" } });
  }

  // 2. liquidation inside the range the price has already covered in the last day
  if (c.day && liq != null && toLiq != null && toLiq > 0) {
    const edge = d.side === "long" ? c.day.low : c.day.high;
    const reached = d.side === "long" ? edge <= liq : edge >= liq;
    if (reached) {
      const need = Math.abs(entry - edge) / entry * 1.1; // 10% beyond the day's extreme
      let fix: Warning["fix"];
      if (d.margin === "isolated") {
        const lev = leverageFor(need, m.maintenance, m.maxLeverage);
        if (lev && lev < d.leverage) fix = { label: "Leverage " + lev + "×", action: { kind: "leverage", value: lev } };
      } else {
        // cross: the distance to liquidation grows about as the position shrinks (collateral ÷ notional less maintenance)
        const factor = Math.floor(((toLiq + m.maintenance) / (need + m.maintenance)) * 20) / 20;
        if (factor >= 0.1 && factor < 1) fix = { label: "Size × " + factor, action: { kind: "size", factor } };
      }
      out.push({ id: "liq-in-range", grave: true, text: `Liquidation at ${est}${fmt(liq, dp)} is inside the last day's range: the price was at ${fmt(edge, dp)} within 24 hours.`, fix, at: { price: edge, label: (d.side === "long" ? "24h low" : "24h high") + ", past your liquidation" } });
    }
  }

  // 3. other accounts' liquidations piled between the stop (or liquidation) and a little beyond: a cascade there runs through
  if (c.liqs?.length) {
    const guard = stop ?? liq;
    if (guard) {
      const near = clusters(c.liqs, d.side).filter((k) => k.usd >= CLUSTER_MIN_USD)
        .filter((k) => (entry - k.price) * dir > 0 && (k.price - guard) * dir > -guard * 0.005) // between entry and 0.5% past the guard
        .sort((a, b) => b.usd - a.usd)[0];
      if (near) {
        const past = near.price * (1 - dir * 0.004);
        const keeps = liq == null || (past - liq) * dir > 0;
        out.push({ id: "cluster", grave: false, text: `${money(near.usd)} of ${d.side === "long" ? "longs" : "shorts"} liquidate at ${fmt(near.price, dp)}, near your ${stop ? "stop" : "liquidation"}: a cascade through it can carry the price there.`, fix: stop && keeps ? { label: "Stop past it, " + fmt(past, dp), action: { kind: "sl", price: Number(past.toFixed(dp)) } } : undefined, at: { price: near.price, label: money(near.usd) + " " + (d.side === "long" ? "longs" : "shorts") + " liquidate" } });
      }
    }
  }

  // 4. high leverage with nothing to close it but liquidation
  if (!stop && d.leverage >= NO_STOP_LEVERAGE && liq != null && toLiq != null && toLiq > 0) {
    const half = entry - dir * (entry * toLiq) / 2;
    out.push({ id: "no-stop", grave: false, text: `${d.leverage}× with no stop: a ${pct(toLiq)} move against you liquidates.`, fix: { label: "Stop at " + fmt(half, dp) + ", half way", action: { kind: "sl", price: Number(half.toFixed(dp)) } }, at: { price: liq, label: "Liquidation" + (d.liq == null ? " (est.)" : "") + ", no stop" } });
  }

  // 5. a market order that walks the book
  if (d.impact != null && d.impact >= IMPACT_MAX) out.push({ id: "impact", grave: false, text: `This size moves the price ${pct(d.impact)} through the book.`, fix: { label: "Half the size", action: { kind: "size", factor: 0.5 } } });

  // 6. the side being opened pays high funding
  if (m.funding != null && m.funding * dir > 0) {
    const perHour = (Math.abs(m.funding) * 3600) / Math.max(1, m.fundingSec);
    if (perHour >= FUNDING_HIGH_PER_HOUR) {
      const day = (perHour / 100) * 24 * entry * d.base;
      out.push({ id: "funding", grave: false, text: `${d.side === "long" ? "Longs" : "Shorts"} pay ${perHour.toFixed(4)}% an hour now: about ${money(day)} a day on this size.` });
    }
  }

  return out.sort((a, b) => Number(b.grave) - Number(a.grave)).slice(0, 2);
}
