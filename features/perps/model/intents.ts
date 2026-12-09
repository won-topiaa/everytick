import type { Pos, Resting } from "./account.ts";

export type IntentKind = "limit" | "stop" | "stop-limit" | "trailing";
export type IntentSource = "ticket" | "chart" | "scale" | "swarm" | "chase" | "close";
export type TriggerBy = "mark" | "last";

export const INTENT_ID_PREFIX = "intent:";
export const MAX_INTENTS_PER_WALLET = 64;

export interface EventTriggerCondition {
  provider: "polymarket" | "kalshi";
  marketId: string;
  title: string;
  outcome: "yes" | "no";
  operator: "gte" | "lte";
  thresholdProb: number;
}

export interface PerpIntent {
  id: string;
  owner: string;
  symbol: string;
  side: "long" | "short";
  kind: IntentKind;
  /** Trigger price (for limit: limit price; for stop/stop-limit: trigger price; for trailing: current dynamic trigger price) */
  price: number;
  /** Execution limit price when `kind === "stop-limit"` */
  limitPrice?: number | null;
  /** Trailing callback fraction (e.g. 0.01 = 1%) when `kind === "trailing"` */
  trailPct?: number | null;
  /** Best favorable extreme seen so far for `kind === "trailing"` */
  peakPrice?: number | null;
  /** Price feed used to evaluate stop triggers (default: "mark" for manipulation resistance) */
  triggerBy?: TriggerBy;
  size: number;
  sizeUsd: number;
  leverage: number;
  margin: "cross" | "isolated";
  sub: number;
  reduceOnly: boolean;
  tp: number | null;
  sl: number | null;
  slippageBps: number;
  source?: IntentSource;
  /** Optional prediction-market probability trigger watched directly by et-node */
  eventCondition?: EventTriggerCondition | null;
  createdAt: number;
  updatedAt: number;
}

export interface PositionExitIntent {
  owner: string;
  symbol: string;
  sub: number;
  side: "long" | "short";
  tp: number | null;
  sl: number | null;
  /** Optional explicit Stop-Limit execution price; when null/omitted, SL executes at Market for guaranteed exit */
  slLimit?: number | null;
  venue?: "phoenix" | "jupiter" | "gmx" | "atomic";
  positionId?: string;
  updatedAt: number;
}

export interface IntentPermit {
  owner: string;
  delegatePub: string;
  expiresAt: number;
  ownerSignature: string;
}

export interface IntentFillNotice {
  id: string;
  symbol: string;
  title: string;
  body: string;
  sig?: string;
  at: number;
}

export function isIntentOrderId(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith(INTENT_ID_PREFIX);
}

export function makeIntentId(now = Date.now(), rand = Math.random()): string {
  const suffix = Math.floor(Math.abs(rand) * 0xffffff)
    .toString(16)
    .padStart(6, "0")
    .slice(0, 6);
  return `${INTENT_ID_PREFIX}${now}-${suffix}`;
}

export function isRestingLimitPrice(
  side: "long" | "short",
  limitPrice: number,
  snap: { mark: number | null; bid?: number | null; ask?: number | null },
): boolean {
  if (!(Number.isFinite(limitPrice) && limitPrice > 0)) return false;
  if (side === "long") {
    const ref = snap.ask != null && snap.ask > 0 ? snap.ask : snap.mark;
    if (!(ref != null && ref > 0)) return true;
    return limitPrice < ref * (1 - 1e-9);
  }
  const ref = snap.bid != null && snap.bid > 0 ? snap.bid : snap.mark;
  if (!(ref != null && ref > 0)) return true;
  return limitPrice > ref * (1 + 1e-9);
}

/**
 * Updates peak/trough extreme and dynamic trigger price for a Trailing Stop intent.
 * - `side === "short"` (selling on pullback from highs): tracks highest `peakPrice`, triggers when `ref <= peakPrice * (1 - trailPct)`.
 * - `side === "long"` (buying on rebound from lows): tracks lowest `peakPrice`, triggers when `ref >= peakPrice * (1 + trailPct)`.
 */
export function stepTrailingIntent(
  intent: Pick<PerpIntent, "side" | "trailPct" | "peakPrice" | "price">,
  refPrice: number,
): { peakPrice: number; triggerPrice: number; moved: boolean; triggered: boolean } {
  const pct = Math.max(0.0005, Math.min(0.5, Number(intent.trailPct) || 0.01));
  if (!(Number.isFinite(refPrice) && refPrice > 0)) {
    return {
      peakPrice: intent.peakPrice ?? intent.price,
      triggerPrice: intent.price,
      moved: false,
      triggered: false,
    };
  }
  if (intent.side === "short") {
    const prevPeak = intent.peakPrice != null && intent.peakPrice > 0 ? intent.peakPrice : refPrice;
    const peakPrice = Math.max(prevPeak, refPrice);
    const triggerPrice = peakPrice * (1 - pct);
    const moved = Math.abs(triggerPrice - intent.price) / Math.max(1e-9, intent.price) > 1e-6;
    const triggered = refPrice <= triggerPrice * (1 + 1e-9);
    return { peakPrice, triggerPrice, moved, triggered };
  }
  const prevTrough = intent.peakPrice != null && intent.peakPrice > 0 ? intent.peakPrice : refPrice;
  const peakPrice = Math.min(prevTrough, refPrice);
  const triggerPrice = peakPrice * (1 + pct);
  const moved = Math.abs(triggerPrice - intent.price) / Math.max(1e-9, intent.price) > 1e-6;
  const triggered = refPrice >= triggerPrice * (1 - 1e-9);
  return { peakPrice, triggerPrice, moved, triggered };
}

export function shouldTriggerIntent(
  intent: PerpIntent,
  snap: { mark: number | null; bid?: number | null; ask?: number | null; last?: number | null },
): { triggered: boolean; refPrice: number | null; updatedPeak?: number; updatedPrice?: number } {
  // Only the server's event watcher has a live probability; the stored price is a sizing reference.
  if (intent.eventCondition) return { triggered: false, refPrice: null };
  if (!(Number.isFinite(intent.price) && intent.price > 0) || !(Number.isFinite(intent.size) && intent.size > 0)) {
    return { triggered: false, refPrice: null };
  }
  const mark = snap.mark != null && Number.isFinite(snap.mark) && snap.mark > 0 ? snap.mark : null;
  const last = snap.last != null && Number.isFinite(snap.last) && snap.last > 0 ? snap.last : null;
  const stopRef = intent.triggerBy === "last" ? (last ?? mark) : mark;

  if (intent.kind === "trailing") {
    if (!stopRef) return { triggered: false, refPrice: null };
    const stepped = stepTrailingIntent(intent, stopRef);
    return {
      triggered: stepped.triggered,
      refPrice: stopRef,
      updatedPeak: stepped.peakPrice,
      updatedPrice: stepped.triggerPrice,
    };
  }

  if (intent.kind === "stop" || intent.kind === "stop-limit") {
    if (!stopRef) return { triggered: false, refPrice: null };
    const hit = intent.side === "long" ? stopRef >= intent.price * (1 - 1e-9) : stopRef <= intent.price * (1 + 1e-9);
    return { triggered: hit, refPrice: stopRef };
  }

  if (intent.side === "long") {
    const validAsk =
      snap.ask != null &&
      Number.isFinite(snap.ask) &&
      snap.ask > 0 &&
      (!mark || Math.abs(snap.ask / mark - 1) < 0.08)
        ? snap.ask
        : null;
    const ref = validAsk ?? mark;
    if (!ref) return { triggered: false, refPrice: null };
    return { triggered: ref <= intent.price * (1 + 1e-9), refPrice: ref };
  }

  const validBid =
    snap.bid != null &&
    Number.isFinite(snap.bid) &&
    snap.bid > 0 &&
    (!mark || Math.abs(snap.bid / mark - 1) < 0.08)
      ? snap.bid
      : null;
  const ref = validBid ?? mark;
  if (!ref) return { triggered: false, refPrice: null };
  return { triggered: ref >= intent.price * (1 - 1e-9), refPrice: ref };
}

export function shouldTriggerExit(
  exit: { side: "long" | "short"; tp: number | null; sl: number | null },
  mark: number | null,
): "tp" | "sl" | null {
  if (!(mark != null && Number.isFinite(mark) && mark > 0)) return null;
  const tp = exit.tp != null && Number.isFinite(exit.tp) && exit.tp > 0 ? exit.tp : null;
  const sl = exit.sl != null && Number.isFinite(exit.sl) && exit.sl > 0 ? exit.sl : null;
  if (exit.side === "long") {
    if (tp != null && mark >= tp * (1 - 1e-9)) return "tp";
    if (sl != null && mark <= sl * (1 + 1e-9)) return "sl";
    return null;
  }
  if (tp != null && mark <= tp * (1 + 1e-9)) return "tp";
  if (sl != null && mark >= sl * (1 - 1e-9)) return "sl";
  return null;
}

/**
 * Institutional CEX TP/SL Execution Rule:
 * - `TP` (Take Profit) -> `Reduce-Only Limit` at `exit.tp` (`tif: "gtc"`): guarantees fill at or better than `exit.tp` with zero negative slippage!
 * - `SL` (Stop Loss)   -> `Reduce-Only Market` (`slippage: 0.03`) by default so gap moves never leave a position unclosed into liquidation (or `Reduce-Only Limit` when `slLimit` is explicitly set).
 */
export function exitExecutionPlan(
  hit: "tp" | "sl",
  exit: Pick<PositionExitIntent, "tp" | "sl" | "slLimit">,
): { kind: "limit" | "market"; price?: number; tif?: "gtc"; slippage: number; reduceOnly: true } {
  if (hit === "tp" && exit.tp != null && exit.tp > 0) {
    return {
      kind: "limit",
      price: exit.tp,
      tif: "gtc",
      slippage: 0.005,
      reduceOnly: true,
    };
  }
  if (hit === "sl" && exit.slLimit != null && exit.slLimit > 0) {
    return {
      kind: "limit",
      price: exit.slLimit,
      tif: "gtc",
      slippage: 0.01,
      reduceOnly: true,
    };
  }
  return {
    kind: "market",
    slippage: 0.03,
    reduceOnly: true,
  };
}

export function intentToResting(i: PerpIntent): Resting {
  return {
    symbol: i.symbol,
    side: i.side === "long" ? "Buy" : "Sell",
    price: i.price,
    size: i.size,
    filled: 0,
    id: i.id,
    sequence: i.id,
    sub: i.sub,
    intentKind: i.kind,
    ...(i.tp != null && i.tp > 0 ? { tp: i.tp } : {}),
    ...(i.sl != null && i.sl > 0 ? { sl: i.sl } : {}),
  };
}

export function mergeAccountWithIntents<T extends { positions: Pos[]; orders: Resting[] }>(
  account: T,
  intents: PerpIntent[],
  exits: PositionExitIntent[],
): T {
  if (!intents.length && !exits.length) return account;
  const positions = exits.length
    ? account.positions.map((p) => {
        const sym = p.symbol.toUpperCase();
        const match =
          exits.find((e) => e.symbol.toUpperCase() === sym && e.sub === p.sub && e.side === p.side) ??
          exits.find((e) => e.symbol.toUpperCase() === sym && e.side === p.side);
        if (!match) return p;
        const nextTp = p.tp ?? match.tp;
        const nextSl = p.sl ?? match.sl;
        if (nextTp === p.tp && nextSl === p.sl) return p;
        return { ...p, tp: nextTp, sl: nextSl };
      })
    : account.positions;

  if (!intents.length) {
    return positions === account.positions ? account : { ...account, positions };
  }
  const existingIds = new Set(account.orders.map((o) => o.id));
  const extra = intents.filter((i) => !existingIds.has(i.id)).map(intentToResting);
  return {
    ...account,
    positions,
    orders: extra.length ? [...extra, ...account.orders] : account.orders,
  };
}

export function canonicalIntentPermitMessage(owner: string, delegatePub: string, expiresAt: number): string {
  return `Everytick Zero-Gas Order Intent Key\nWallet: ${owner}\nDelegate: ${delegatePub}\nExpires: ${expiresAt}`;
}

export function canonicalIntentActionMessage(owner: string, ts: number, actionJson: string): string {
  return `et-intent-v1\n${owner}\n${ts}\n${actionJson}`;
}
