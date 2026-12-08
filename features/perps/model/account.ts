/**
 * A Phoenix account payload read into positions (with each one's liquidation estimate, counting the others in the
 * same subaccount), resting orders and collateral. Pure, so the server (the agent's watch) reads accounts the same
 * way the screen does. Moved out of Blotter.tsx on 17 Nov, unchanged.
 */
import { liquidationEstimate, maintenanceFraction } from "./liq.ts";
import { dash, loc, lotsToSize } from "../../../lib/format.ts";
import type { MarketRow } from "../useLive";

export interface Pos {
  symbol: string; side: "long" | "short"; size: number; entry: number; mark: number | null;
  liq: number | null; margin: number | null; pnl: number | null; tp: number | null; sl: number | null;
  /** trader subaccount holding it: 0 is the cross account, others are isolated */
  sub: number; isolated: boolean;
  /** what the position is worth at the mark: |size| × mark */
  value: number | null;
  /** the margin it holds: for a cross position its value over the market's highest leverage (Phoenix's "Margin"); for an isolated one, what is in its own account */
  held: number | null;
  /** its gain as a share of its margin: for a cross position the margin it was opened with (entry value over the market's highest leverage), for an isolated one what is in its own account */
  pnlPct: number | null;
  /** its value over the account's margin equity: how leveraged this one position makes the account */
  lev: number | null;
  /**
   * the leverage the trader set when opening it, shown fixed as exchanges do (owner, 1 Dec 2026: "show the leverage I
   * set, not one that drifts"): what the ticket recorded (features/perps/setleverage.ts), or for an isolated position
   * worked back from the margin it was opened with (isoSetLeverage); null for a cross one nothing was recorded for
   */
  setLev?: number | null;
}
export interface Resting {
  symbol: string; side: string; price: number; size: number; filled: number; id: string; sequence: string; sub: number;
  tp?: number | null; sl?: number | null; intentKind?: "limit" | "stop" | "stop-limit" | "trailing";
}
export interface CollateralAsset {
  symbol: string; amount: number; usd: number | null; isolated?: boolean;
}


/** Phoenix keeps collateral in quote lots: 1,000,000 per USD. */
const QUOTE_LOTS_PER_USD = 1e6;

/* eslint-disable @typescript-eslint/no-explicit-any */
export function parseAccount(payload: any, markets: MarketRow[]) {
  const subs: any[] = payload?.state?.snapshot?.subaccounts || [];
  const cross = subs.find((x) => Number(x.subaccountIndex) === 0) || null;
  const usdOf = (lots: unknown) => { const n = Number(lots); return Number.isFinite(n) ? n / QUOTE_LOTS_PER_USD : null; };
  // USDC plus SOL posted, the SOL at what Phoenix counts it for (spotUsd, from the account route); without the SOL a
  // trader whose collateral is SOL had nothing to size from
  const spot = typeof payload?.spotUsd === "number" && Number.isFinite(payload.spotUsd) ? payload.spotUsd : 0;
  const collateral = cross ? (usdOf(cross.collateral) ?? 0) + spot : null;
  // The SOL posted, at what it would sell for: from the markets on the screen (the price moves between readings of
  // the account), else from the server's reading, else (neither known) at what it is counted for, which is less.
  const solRow = (cross?.spotCollaterals || []).find((x: any) => x.symbol === "SOL");
  const solPosted = solRow ? Number(solRow.balance) / Math.pow(10, Number(solRow.decimals) || 9) : 0;
  const solMark = markets.find((m) => m.symbol === "SOL")?.mark ?? null;
  const hasOtherSpot = (cross?.spotCollaterals || []).some((r: any) => r.symbol !== "SOL" && Number(r.balance) > 0);
  const spotUnknown = hasOtherSpot && (payload?.spotUsd == null || payload?.spotWorthUsd == null);
  const solWorth = hasOtherSpot ? Number(payload?.spotWorthUsd) : !(solPosted > 0) ? 0
    : solMark && solMark > 0 ? solPosted * solMark
    : typeof payload?.spotWorthUsd === "number" && Number.isFinite(payload.spotWorthUsd) ? payload.spotWorthUsd : spot;
  const positions: Pos[] = [];
  const orders: Resting[] = [];
  for (const sub of subs) {
    const index = Number(sub.subaccountIndex) || 0;
    const subCollateral = (usdOf(sub.collateral) ?? 0) + (index === 0 ? spot : 0);
    // rows first, so each position's liquidation estimate can count the others in the same account
    const rowsHere = (sub.positions || []).map((p: any) => {
      const market = markets.find((m) => m.symbol === p.symbol);
      const rawDec = market?.baseLotsDecimals ?? payload?.decimals?.[p.symbol];
      // Never fall back to dec=0 when both markets and payload.decimals lack baseLotsDecimals (prevents 10,000x inflated sizes).
      if (typeof rawDec !== "number" || !Number.isInteger(rawDec)) return null;
      const size = lotsToSize(p.basePositionLots, rawDec);
      const entry = Number(p.entryPriceUsd);
      const mark = market?.mark ?? null;
      // ticks to USD from the position's own entry (exact for this market), else the market's tick size
      const tickUsd = Number(p.entryPriceTicks) > 0 && entry > 0 ? entry / Number(p.entryPriceTicks) : market?.tick || null;
      const trig = (list: any[]) => {
        const live = (list || []).find((t) => !t.status || /active|pending|open/i.test(String(t.status)));
        const ticks = Number(live?.trigger?.triggerPriceTicks);
        return tickUsd && ticks > 0 ? ticks * tickUsd : null;
      };
      return {
        p, market, size, entry, mark,
        tp: trig([...(p.conditionalTakeProfitTriggers || []), ...(p.takeProfitTriggers || [])]),
        sl: trig([...(p.conditionalStopLossTriggers || []), ...(p.stopLossTriggers || [])]),
        mm: maintenanceFraction(market),
      };
    }).filter((r: any) => r != null && r.size != null && r.size !== 0);
    for (const r of rowsHere) {
      const s = r.size as number;
      const est = liquidationEstimate({ size: s, entry: r.entry, mark: r.mark, maintenance: r.mm }, subCollateral,
        rowsHere.filter((o: any) => o !== r).map((o: any) => ({ size: o.size, entry: o.entry, mark: o.mark, maintenance: o.mm })));
      const ref = r.mark ?? r.entry;
      const liq = est != null && (s > 0 ? est < ref : est > ref) ? est : null;
      // The figures a positions table carries, worked out the way Phoenix's own table does (checked against it for
      // one account on 19 Nov 2026, to the cent): value at the mark; margin = value over the market's highest
      // leverage; gain as a share of the margin the position was opened with.
      const maxLev = Number(r.market?.maxLeverage) > 0 ? Number(r.market.maxLeverage) : null;
      const pnl = r.mark != null && Number.isFinite(r.entry) ? (r.mark - r.entry) * s : null;
      const value = ref > 0 ? Math.abs(s) * ref : null;
      const opened = maxLev && r.entry > 0 ? (Math.abs(s) * r.entry) / maxLev : null;
      positions.push({
        symbol: r.p.symbol,
        side: s > 0 ? "long" : "short",
        size: s,
        entry: r.entry,
        mark: r.mark,
        liq,
        margin: index === 0 ? null : subCollateral,
        pnl,
        tp: r.tp, sl: r.sl,
        sub: index,
        isolated: index !== 0,
        value,
        held: index === 0 ? (maxLev && value != null ? value / maxLev : null) : subCollateral,
        // an isolated position's margin is what is in its own account: its gain is a share of that
        pnlPct: pnl == null ? null : index !== 0 ? (subCollateral > 0 ? pnl / subCollateral : null) : opened ? pnl / opened : null,
        lev: null,
        setLev: index !== 0 ? isoSetLeverage(s, r.entry, subCollateral) : null,
      });
    }
    for (const group of sub.orders || []) {
      const market = markets.find((m) => m.symbol === group.symbol);
      const pending = ((sub.pendingTriggers || []) as { symbol?: string; greater?: boolean; triggerTicks?: string }[]).filter(
        (t) => t.symbol === group.symbol && Number(t.triggerTicks) > 0,
      );
      const tickUsd = market?.tick || null;
      for (const o of group.orders || []) {
        const rawDec = market?.baseLotsDecimals ?? payload?.decimals?.[group.symbol];
        if (typeof rawDec !== "number" || !Number.isInteger(rawDec)) continue;
        const size = lotsToSize(o.sizeRemainingLots, rawDec) || 0;
        const initial = lotsToSize(o.initialSizeLots, rawDec) || size;
        const sideStr = String(o.side || "");
        const long = /bid|buy|long/i.test(sideStr);
        let ordTp: number | null = null;
        let ordSl: number | null = null;
        if (tickUsd && pending.length) {
          for (const t of pending) {
            const px = Number(t.triggerTicks) * tickUsd;
            if (!(px > 0) || !Number.isFinite(px)) continue;
            const isTp = long ? !!t.greater : !t.greater;
            if (isTp && ordTp == null) ordTp = px;
            else if (!isTp && ordSl == null) ordSl = px;
          }
        }
        orders.push({
          symbol: group.symbol,
          side: sideStr,
          price: Number(o.priceUsd),
          size,
          filled: Math.max(0, initial - size),
          id: group.symbol + ":" + index + ":" + o.orderSequenceNumber,
          sequence: String(o.orderSequenceNumber),
          sub: index,
          ...(ordTp != null ? { tp: ordTp } : {}),
          ...(ordSl != null ? { sl: ordSl } : {}),
        });
      }
    }
  }
  const trades = rows(payload?.trades).map((t) => ({
    time: when(t.timestamp || t.time),
    symbol: String(t.symbol || t.marketSymbol || ""),
    side: String(t.side || ""),
    size: String(t.baseQty || t.size || ""),
    price: String(t.price || t.priceUsd || ""),
    pnl: String(t.realizedPnl ?? t.pnl ?? dash),
  }));
  const funding = rows(payload?.funding).map((f) => ({
    time: when(f.timestamp || f.time),
    symbol: String(f.symbol || ""),
    amount: String(f.fundingPayment ?? f.amount ?? f.payment ?? dash),
  }));
  // Rows keep their place. The venue lists an account's positions in an order that changes from one read to the
  // next (SOL over ETH on one screen, ETH over SOL on the next, the same account, 19 Nov 2026): a row a hand is going
  // to (Market, to close it) must not be another row when the press lands. Cross first (they share one margin),
  // then isolated; within each by market name, then side. Orders the same way, then by price.
  const byName = (a: { symbol: string; side?: string }, b: { symbol: string; side?: string }) => a.symbol.localeCompare(b.symbol) || String(a.side).localeCompare(String(b.side));
  positions.sort((a, b) => Number(!!a.isolated) - Number(!!b.isolated) || byName(a, b));
  orders.sort((a, b) => byName(a, b) || (Number(a.price) || 0) - (Number(b.price) || 0));
  const isolatedUsd = subs.filter((x) => Number(x.subaccountIndex) !== 0).reduce((a, x) => a + (usdOf(x.collateral) || 0), 0);
  const balances = [
    ...(collateral != null ? [{ asset: "USD (cross)", amount: loc(collateral, { maximumFractionDigits: 2 }) }] : []),
    ...(isolatedUsd > 0 ? [{ asset: "USD (isolated)", amount: loc(isolatedUsd, { maximumFractionDigits: 2 }) }] : []),
    ...((cross?.spotCollaterals || []).map((x: any) => ({ asset: String(x.symbol || "Spot"), amount: String(Number(x.balance) / Math.pow(10, Number(x.decimals) || 0)) }))),
  ];
  // `isolatedUsd`: the margin set aside in isolated positions' own accounts. It is the trader's money as much as the
  // cross balance is; leaving it out made an account that trades isolated read as worth only its unrealized PnL.
  //
  // Two figures, never to be swapped:
  //   `collateral` is what an order in the cross account can be sized from: USDC plus posted SOL at what Phoenix
  //                counts it for. It is not what the trader has.
  //   `worth`      is what the trader has in this account: USDC, posted SOL at its price, the isolated margin, and
  //                what the open positions have made or lost. Every total on a screen is built from this one.
  //   `available`  is what a new order in the cross account can still be sized from: the margin figure, plus what
  //                the cross positions have made or lost, less the margin they hold. Sizing from `collateral`
  //                offered money that open positions were already using, and Phoenix refused the order.
  const usdc = cross ? usdOf(cross.collateral) ?? 0 : 0;
  const positiveSpot = (cross?.spotCollaterals || []).filter((x: any) => Number(x.balance) > 0);
  const collateralAssets: CollateralAsset[] = [];
  if (usdc > 1e-6) collateralAssets.push({ symbol: "USDC", amount: usdc, usd: usdc });
  for (const x of positiveSpot) {
    const sym = String(x.symbol || "Spot");
    const amt = Number(x.balance) / Math.pow(10, Number(x.decimals) || 0);
    if (!(amt > 0)) continue;
    let usdVal: number | null = null;
    if (sym === "SOL") usdVal = solWorth > 0 ? solWorth : null;
    else if (positiveSpot.length === 1 && typeof payload?.spotWorthUsd === "number" && Number.isFinite(payload.spotWorthUsd)) usdVal = payload.spotWorthUsd;
    else {
      const m = markets.find((row) => row.symbol === sym)?.mark ?? null;
      if (m && m > 0) usdVal = amt * m;
    }
    collateralAssets.push({ symbol: sym, amount: amt, usd: usdVal });
  }
  if (isolatedUsd > 1e-6) collateralAssets.push({ symbol: "USDC", amount: isolatedUsd, usd: isolatedUsd, isolated: true });
  const pnl = positions.reduce((a, p) => a + (p.pnl || 0), 0);
  const worth = subs.length && !spotUnknown ? usdc + solWorth + isolatedUsd + pnl : null;
  const crossPos = positions.filter((p) => !p.isolated);
  const crossOrders = orders.filter((o) => o.sub === 0 && o.size > 0);
  // Resting limit orders in subaccount 0 reserve Phoenix initial margin on worst-case net exposure per market
  let orderHeld = 0;
  if (crossOrders.length > 0) {
    const bySym = new Map<string, Resting[]>();
    for (const o of crossOrders) {
      const list = bySym.get(o.symbol);
      if (list) list.push(o);
      else bySym.set(o.symbol, [o]);
    }
    for (const [sym, list] of bySym) {
      const market = markets.find((m) => m.symbol === sym);
      const maxLev = Number(market?.maxLeverage) > 0 ? Number(market!.maxLeverage) : null;
      if (!maxLev) continue;
      const curPos = crossPos.find((p) => p.symbol === sym)?.size ?? 0;
      let bidBase = 0, askBase = 0, bidNotional = 0, askNotional = 0;
      for (const o of list) {
        const isBid = /bid|long|buy/i.test(o.side);
        const refPx = Math.max(o.price || 0, market?.mark || 0);
        if (isBid) { bidBase += o.size; bidNotional += o.size * refPx; }
        else { askBase += o.size; askNotional += o.size * refPx; }
      }
      const worstLong = Math.abs(curPos + bidBase);
      const worstShort = Math.abs(curPos - askBase);
      const worstBase = Math.max(worstLong, worstShort);
      const extraBase = Math.max(0, worstBase - Math.abs(curPos));
      if (extraBase > 0) {
        const avgPx = worstLong >= worstShort
          ? (bidBase > 0 ? bidNotional / bidBase : (market?.mark || 0))
          : (askBase > 0 ? askNotional / askBase : (market?.mark || 0));
        orderHeld += (extraBase * avgPx) / maxLev;
      }
    }
  }
  const equity = collateral != null && !spotUnknown ? collateral + crossPos.reduce((a, p) => a + (p.pnl || 0), 0) : null;
  const used = crossPos.reduce((a, p) => a + (p.held || 0), 0) + orderHeld;
  const available = equity != null ? Math.max(0, equity - used) : null;
  for (const p of positions) {
    const base = p.isolated ? (p.margin || 0) + (p.pnl || 0) : equity;
    p.lev = p.value != null && base && base > 0 ? p.value / base : null;
  }
  const exposure = positions.reduce((a, p) => a + (p.value || 0), 0);
  return { open: !!payload?.open, collateral, isolatedUsd, usdc, sol: { posted: solPosted, worth: solWorth, counted: spot }, collateralAssets, pnl, worth, equity, used, available, exposure, positions, orders, trades, funding, balances };
}

function fmtAssetQty(symbol: string, amount: number) {
  if (symbol === "USDC") return amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dp = amount >= 100 ? 2 : amount >= 0.01 ? 4 : 6;
  return amount.toLocaleString("en-US", { maximumFractionDigits: dp });
}

/** Human-readable breakdown of what collateral assets sit in the Phoenix account (USDC, SOL, other spot). */
export function collateralBreakdown(
  account: { collateralAssets?: CollateralAsset[]; usdc?: number; sol?: { posted: number; worth: number }; isolatedUsd?: number } | null | undefined,
  opts?: { usd?: boolean },
): string | null {
  if (!account) return null;
  const showUsd = opts?.usd !== false;
  let rows = account.collateralAssets;
  if (!rows) {
    rows = [];
    if ((account.usdc ?? 0) > 1e-6) rows.push({ symbol: "USDC", amount: account.usdc!, usd: account.usdc! });
    if ((account.sol?.posted ?? 0) > 0) rows.push({ symbol: "SOL", amount: account.sol!.posted, usd: account.sol!.worth || null });
    if ((account.isolatedUsd ?? 0) > 1e-6) rows.push({ symbol: "USDC", amount: account.isolatedUsd!, usd: account.isolatedUsd!, isolated: true });
  }
  const parts = rows
    .filter((r) => r.amount > 1e-6)
    .map((r) => {
      const base = `${fmtAssetQty(r.symbol, r.amount)} ${r.symbol}${r.isolated ? " (iso)" : ""}`;
      if (showUsd && r.symbol !== "USDC" && r.usd != null && r.usd > 0) {
        return `${base} ($${r.usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`;
      }
      return base;
    });
  return parts.length ? parts.join(" · ") : null;
}

/** Compact collateral asset list without inline USD valuations, for tight ticket rows. */
export function collateralShort(
  account: { collateralAssets?: CollateralAsset[]; usdc?: number; sol?: { posted: number; worth: number }; isolatedUsd?: number } | null | undefined,
): string | null {
  return collateralBreakdown(account, { usd: false });
}

function rows(v: any): any[] {
  if (Array.isArray(v)) return v;
  if (Array.isArray(v?.data)) return v.data;
  if (Array.isArray(v?.history)) return v.history;
  return [];
}
function when(v: unknown) {
  if (typeof v === "string" && v.includes("T")) return new Date(v).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return dash;
  return new Date((n > 1e12 ? n : n * 1000)).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

/**
 * The leverage an isolated position was opened with, from the margin in its own account: the ticket moves the
 * position's value at entry over the leverage, 2% more for fees and the spread (relay/server.mjs, isolated orders),
 * so the leverage set is about entry value × 1.02 ÷ margin, rounded to a whole number as the ticket's slider sets it.
 */
export function isoSetLeverage(size: number, entry: number, margin: number | null): number | null {
  if (!(margin != null && margin > 0) || !(entry > 0) || !Number.isFinite(size) || size === 0) return null;
  const raw = (Math.abs(size) * entry * 1.02) / margin;
  return raw >= 0.5 ? Math.max(1, Math.round(raw)) : null;
}
