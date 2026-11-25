/**
 * Solving an intent: every recipe that can make the position asked for, priced from live inputs passed in, ranked,
 * with the reason each loser lost. Pure; the server gathers the inputs (perp venues, yields, Hylo's xSOL, daily
 * volatility) and the plan's legs are built later by the builders the tickets already use.
 * Spec: claude/intent-engine-atomic-execution-spec-2026-11-17.md, B3.
 *
 * The score is what the plan is expected to cost over the trader's horizon, in dollars (fees, funding, borrow,
 * Hylo's carry), plus a price for risk: how much of the budget a 2σ move over that horizon could take through
 * a liquidation, and a small fixed price per lego that can break on its own (a peg, a withdrawal queue).
 */
import type { Intent } from "./parse.ts";

/** `costKnown`: false where a venue charges something we do not read: such a plan is shown, never chosen, because it
 *  cannot be compared. `borrowYear`: a pool venue's borrow fee per side (Jupiter), paid instead of funding. */
export interface PerpIn { venue: string; symbol: string; mark: number | null; fundingYear: number | null; borrowYear?: { long: number; short: number } | null; maxLeverage: number | null; takerFee: number; executable: boolean; costKnown: boolean; /** false where its ticket here cannot carry a stop */ stops?: boolean; /** the size up to which `takerFee` holds (a pool's price impact grows past it) */ feeUpTo?: number; /** an order book's levels ([price, units], best first), where the venue fills from one */ book?: { bids: [number, number][]; asks: [number, number][]; mid: number | null } | null }

/**
 * What filling `usd` against an order book costs beyond its mid, as a fraction of the dollars: the levels are walked
 * best first and the average price is compared with the mid. Null when the levels kept do not hold that much, so a
 * plan never prices an order deeper than the book it read.
 */
export function walkImpact(levels: [number, number][], mid: number | null, usd: number): number | null {
  if (!(usd > 0)) return 0;
  if (!mid || !levels.length) return null;
  let left = usd, units = 0;
  for (const [px, size] of levels) {
    const take = Math.min(left, px * size);
    units += take / px; left -= take;
    if (left <= 1e-9) break;
  }
  if (left > 1e-9) return null;
  return Math.abs(usd / units / mid - 1);
}
/** entering and later leaving the same size: in on one side of the book, out on the other */
export function roundTrip(book: NonNullable<PerpIn["book"]>, side: "long" | "short", usd: number): number | null {
  const a = walkImpact(book.asks, book.mid, usd), b = walkImpact(book.bids, book.mid, usd);
  return a == null || b == null ? null : a + b;
}
export interface YieldIn { id: string; name: string; venue: string; apy: number; tvlUsd: number; capRoomUsd: number | null; queue: boolean; peg: boolean }
export interface XsolIn { leverage: number; costYear: number; paused: boolean; capRoomUsd: number | null }
export interface Inputs {
  perps: PerpIn[];
  /** dollar yields: Kamino USDC supply, Jupiter Earn, vaults, Hylo's staked hyUSD */
  yields: YieldIn[];
  xsol: XsolIn | null;
  /** daily volatility by symbol, as a fraction (1-day σ of returns) */
  vol: Record<string, number>;
  /** what a swap costs us all-in, as a fraction (route + our fee) */
  swapCost: number;
  /** a token's own cost to buy, where its pools move more than a major's (the swap fee plus the pool's move) */
  spotCost?: Record<string, number>;
  /** spot tokens a 1× hold can be swapped into, by symbol */
  spot: Record<string, string>;
}

export type Leg =
  | { kind: "swap"; to: string; usd: number }
  | { kind: "perp"; venue: string; symbol: string; side: "long" | "short"; leverage: number; marginUsd: number; stopPct: number | null }
  | { kind: "supply"; id: string; name: string; venue: string; usd: number }
  | { kind: "xsol"; usd: number };

export interface Plan {
  id: string;
  title: string;
  legs: Leg[];
  /** leverage the plan actually holds (xSOL's moves; a perp's does not) */
  leverage: number;
  /** expected cost over the horizon, dollars; negative: it earns */
  costUsd: number;
  /** what a 2σ move over the horizon could take, dollars, plus the price of legos that can break on their own */
  riskUsd: number;
  /** price distance to liquidation as a fraction of the price; null: none */
  liqDistance: number | null;
  /** yearly rate it earns, when earning is the point */
  apy: number | null;
  notes: string[];
  score: number;
  /** filled for the plans that lost: why, in one line */
  lost?: string;
}

const HORIZON_DAYS = { hour: 1 / 24, day: 1, week: 7, open: 30 } as const;
const LEGO_RISK = 0.002;   // per lego that can break by itself (peg, queue), as a fraction of what sits in it
const MAJORS_VOL: Record<string, number> = { SOL: 0.045, BTC: 0.03, ETH: 0.038 };

function volOf(sym: string, inp: Inputs) { return inp.vol[sym] ?? MAJORS_VOL[sym] ?? 0.06; }
/** a perp's liquidation distance at leverage L: what is left after the maintenance share of the initial margin */
export function liqDistanceAt(L: number, maxLeverage: number | null) {
  const maint = 1 / (2 * Math.max(1, maxLeverage || 20));
  return Math.max(0, 1 / L - maint);
}
/** how much of the margin a 2σ move over the horizon takes through a liquidation, as a fraction of the margin */
export function liqRisk(dist: number, dailyVol: number, days: number) {
  const move = 2 * dailyVol * Math.sqrt(Math.max(days, 1 / 24));
  return dist <= 0 ? 1 : dist >= move ? 0 : (move - dist) / move;
}

export function solve(intent: Intent, inp: Inputs, budgetUsd: number): { best: Plan | null; others: Plan[]; refused: string | null } {
  const days = HORIZON_DAYS[intent.limits.horizon || "open"];
  const { asset, side } = intent.exposure;
  const L = intent.exposure.leverage;
  const plans: Plan[] = [];
  const refusals: string[] = [];
  if (!(budgetUsd > 0)) return { best: null, others: [], refused: "Say how much to put in." };

  // ── dollars that earn ──
  if (asset === "USD") {
    const floor = (intent.limits.minYieldPct ?? 0) / 100;
    const ranked = inp.yields.filter((y) => y.apy > 0).map((y) => ({ y, net: y.apy - (y.queue ? 0.01 : 0) - (y.peg ? LEGO_RISK * 365 / days / 10 : 0) })).sort((a, b) => b.net - a.net);
    // one place, then the best place split by what each can still take
    for (const { y } of ranked.slice(0, 4)) {
      if (y.capRoomUsd != null && y.capRoomUsd < budgetUsd) continue;
      const earn = budgetUsd * y.apy * days / 365;
      plans.push({ id: "yield:" + y.id, title: y.name + " (" + y.venue + ")", legs: [{ kind: "supply", id: y.id, name: y.name, venue: y.venue, usd: budgetUsd }], leverage: 1,
        costUsd: -earn, riskUsd: (y.peg || y.queue ? LEGO_RISK : 0) * budgetUsd, liqDistance: null, apy: y.apy,
        notes: [...(y.queue ? ["Withdrawals wait in a queue."] : []), ...(y.peg ? ["Paid in a dollar that keeps its peg by design, not by a bank."] : [])], score: 0 });
    }
    let left = budgetUsd; const legs: Leg[] = []; let earned = 0;
    for (const { y } of ranked) {
      if (left <= 0) break;
      const take = Math.min(left, y.capRoomUsd ?? left);
      if (take < 1) continue;
      legs.push({ kind: "supply", id: y.id, name: y.name, venue: y.venue, usd: take }); earned += take * y.apy; left -= take;
      if (legs.length === 3) break;
    }
    if (legs.length > 1 && left <= 0) plans.push({ id: "yield:split", title: "Split across " + legs.length + " places", legs, leverage: 1, costUsd: -earned * days / 365, riskUsd: LEGO_RISK * budgetUsd * legs.length / 2, liqDistance: null, apy: earned / budgetUsd, notes: ["Each place is filled up to what it can still take."], score: 0 });
    for (const p of plans) if (floor && (p.apy || 0) < floor) { p.lost = "pays " + (100 * (p.apy || 0)).toFixed(1) + "%, under your " + (floor * 100) + "% floor"; }
    if (plans.length && plans.every((p) => p.lost)) refusals.push("Nothing pays " + floor * 100 + "% a year on dollars right now; the best is " + (100 * Math.max(...plans.map((p) => p.apy || 0))).toFixed(1) + "%.");
  }

  // ── delta-neutral: hold the asset, short the same units where shorts are paid ──
  else if (side === "neutral") {
    const payers = inp.perps.filter((p) => p.symbol === asset && p.executable && p.costKnown && (p.fundingYear ?? 0) > 0).sort((a, b) => (b.fundingYear || 0) - (a.fundingYear || 0));
    if (!payers.length) refusals.push("Shorts are not being paid on " + asset + " anywhere right now, so there is no funding to earn.");
    for (const v of payers.slice(0, 3)) {
      // spot S and a 2× short of the same S: S + S/2 = budget
      const S = budgetUsd * 2 / 3, margin = S / 2;
      const depth = v.book ? roundTrip(v.book, "short", S) : 0;
      if (depth == null) continue;   // deeper than the book read: not priced, not offered
      const fees = S * (inp.swapCost + 2 * v.takerFee + depth);
      const earn = S * (v.fundingYear || 0) * days / 365;
      const dist = liqDistanceAt(2, v.maxLeverage);
      plans.push({ id: "neutral:" + v.venue, title: asset + " held, shorted on " + v.venue, leverage: 0,
        legs: [{ kind: "swap", to: asset, usd: S }, { kind: "perp", venue: v.venue, symbol: asset, side: "short", leverage: 2, marginUsd: margin, stopPct: null }],
                // a liquidated short here is not a lost margin: the spot gained what the short lost. What is lost is the
        // venue's liquidation penalty and the hedge itself, priced at 2% of the units
        costUsd: fees - earn, riskUsd: liqRisk(dist, volOf(asset, inp), days) * S * 0.02, liqDistance: dist, apy: v.fundingYear,
        notes: ["The short can be liquidated if " + asset + " rises about " + Math.round(dist * 100) + "% before you add margin; the spot gains the same."], score: 0 });
    }
    if (payers.length && !plans.length) refusals.push("Shorts are paid on " + asset + ", but the book we read cannot take a short of $" + Math.round(budgetUsd * 2 / 3).toLocaleString("en-US") + "; try a smaller amount.");
  }

  // ── a direction ──
  else {
    const noLiq = !!intent.limits.noLiquidation;
    // SOL through Hylo's xSOL: leverage without a liquidation price, topped down with spot SOL to reach L
    if (asset === "SOL" && side === "long" && inp.xsol && !inp.xsol.paused && inp.xsol.leverage > 1) {
      const xL = inp.xsol.leverage;
      const f = L <= 1 ? 0 : Math.min(1, (L - 1) / (xL - 1));
      const eff = 1 + f * (xL - 1);
      if (f > 0 && (inp.xsol.capRoomUsd == null || inp.xsol.capRoomUsd >= budgetUsd * f)) {
        const legs: Leg[] = [{ kind: "xsol", usd: budgetUsd * f }];
        if (f < 1) legs.push({ kind: "swap", to: "SOL", usd: budgetUsd * (1 - f) });
        plans.push({ id: "xsol", title: f < 1 ? "xSOL with SOL" : "xSOL", legs, leverage: eff,
          costUsd: budgetUsd * (f * inp.xsol.costYear * days / 365 + inp.swapCost), riskUsd: LEGO_RISK * budgetUsd * f, liqDistance: null, apy: null,
          notes: ["No liquidation price: xSOL's leverage moves with SOL instead (now " + xL.toFixed(2) + "×).", ...(eff + 0.05 < L ? ["Reaches " + eff.toFixed(2) + "×, not " + L + "×: xSOL's leverage is " + xL.toFixed(2) + "× today."] : []), ...(intent.limits.maxLossPct ? ["xSOL cannot carry a stop; it is held, not stopped."] : [])], score: 0 });
      }
    }
    if (L <= 1 && side === "long" && inp.spot[asset]) {
      const cost = inp.spotCost?.[asset] ?? inp.swapCost;
      plans.push({ id: "spot", title: "Buy " + asset, legs: [{ kind: "swap", to: asset, usd: budgetUsd }], leverage: 1, costUsd: budgetUsd * cost, riskUsd: 0, liqDistance: null, apy: null,
        notes: cost > inp.swapCost + 0.0005 ? ["The buy moves its pools about " + ((cost - inp.swapCost) * 100).toFixed(2) + "% at most; the route splits it where it can."] : [], score: 0 });
    }
    for (const v of inp.perps.filter((p) => p.symbol === asset && p.executable)) {
      if (v.maxLeverage != null && v.maxLeverage < L) continue;
      const notional = budgetUsd * L;
      const funding = (side === "long" ? 1 : -1) * (v.fundingYear || 0) * notional * days / 365;
      // a pool venue's borrow fee: paid by either side, on the whole position, never received
      const borrow = (v.borrowYear ? (side === "long" ? v.borrowYear.long : v.borrowYear.short) : 0) * notional * days / 365;
      // an order book's depth: what the size moves the price, going in and coming out (a pool fills at its oracle)
      const depth = v.book ? roundTrip(v.book, side as "long" | "short", notional) : 0;
      const fees = 2 * v.takerFee * notional + (depth || 0) * notional;
      const dist = liqDistanceAt(L, v.maxLeverage);
      const stopPct = intent.limits.maxLossPct ? intent.limits.maxLossPct / L : null;
      const p: Plan = { id: "perp:" + v.venue, title: (side === "long" ? "Long" : "Short") + " " + asset + "-PERP on " + v.venue, leverage: L,
        legs: [{ kind: "perp", venue: v.venue, symbol: asset, side: side as "long" | "short", leverage: L, marginUsd: budgetUsd, stopPct }],
        costUsd: fees + funding + borrow, riskUsd: liqRisk(dist, volOf(asset, inp), days) * budgetUsd, liqDistance: dist, apy: null,
        notes: [...(depth && depth * notional >= 0.5 ? ["The size moves " + v.venue + "'s book about " + (depth * 50).toFixed(2) + "% each way: $" + (depth * notional).toFixed(2) + " in and out."] : []), v.borrowYear ? "Pays the pool a borrow fee of about $" + borrow.toFixed(2) + " over the horizon (" + (100 * (side === "long" ? v.borrowYear.long : v.borrowYear.short)).toFixed(1) + "% a year now; it moves with the pool's use)."
          : (funding >= 0 ? "Pays " : "Is paid ") + "funding of about $" + Math.abs(funding).toFixed(2) + " over the horizon.", ...(stopPct ? ["A stop " + stopPct.toFixed(1) + "% away keeps the loss near " + intent.limits.maxLossPct + "%."] : [])], score: 0 };
      if (noLiq) p.lost = "has a liquidation price, about " + Math.round(dist * 100) + "% away";
      else if (v.feeUpTo && notional > v.feeUpTo) p.lost = v.venue + "'s price impact past $" + Math.round(v.feeUpTo / 1000) + "k a trade is not read here";
      else if (depth == null) p.lost = v.venue + "'s book, as read, does not hold $" + Math.round(notional).toLocaleString("en-US") + " a side";
      else if (!v.costKnown) p.lost = v.venue + "'s borrow fee is not read here, so it cannot be compared";
      else if (stopPct && v.stops === false) p.lost = v.venue + "'s ticket here cannot carry the stop your loss limit needs";
      plans.push(p);
    }
    if (!plans.some((p) => !p.lost)) refusals.push(noLiq
      ? "Nothing holds " + asset + " " + side + " at " + L + "× without a liquidation price" + (asset === "SOL" ? " right now (xSOL is " + (inp.xsol?.paused ? "paused" : "not available") + ")." : "; only SOL has one (Hylo's xSOL).")
      : "No venue we route to lists " + asset + " at " + L + "×.");
  }

  for (const p of plans) p.score = p.costUsd + p.riskUsd;
  const ok = plans.filter((p) => !p.lost).sort((a, b) => a.score - b.score);
  const best = ok[0] || null;
  for (const p of ok.slice(1)) p.lost = why(p, best!);
  const others = [...ok.slice(1), ...plans.filter((p) => p.lost && !ok.includes(p))].slice(0, 2);
  return { best, others, refused: best ? null : refusals[0] || "No plan fits that." };
}

/** one line: why this plan lost to the best one */
function why(p: Plan, best: Plan): string {
  const dc = p.costUsd - best.costUsd, dr = p.riskUsd - best.riskUsd;
  if (Math.abs(dr) > Math.abs(dc)) return "more at risk: $" + p.riskUsd.toFixed(2) + " against $" + best.riskUsd.toFixed(2);
  return (p.costUsd < 0 ? "earns $" + (-p.costUsd).toFixed(2) : "costs $" + p.costUsd.toFixed(2)) + " against " + (best.costUsd < 0 ? "$" + (-best.costUsd).toFixed(2) + " earned" : "$" + best.costUsd.toFixed(2));
}
