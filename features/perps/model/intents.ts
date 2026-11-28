import type { Pos, Resting } from "./account.ts";

export type IntentKind = "limit" | "stop";
export type IntentSource = "ticket" | "chart" | "scale" | "swarm" | "chase" | "close";

export const INTENT_ID_PREFIX = "intent:";
export const MAX_INTENTS_PER_WALLET = 64;

export interface PerpIntent {
  id: string;
  owner: string;
  symbol: string;
  side: "long" | "short";
  kind: IntentKind;
  price: number;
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

export function shouldTriggerIntent(
  intent: PerpIntent,
  snap: { mark: number | null; bid?: number | null; ask?: number | null },
): { triggered: boolean; refPrice: number | null } {
  if (!(Number.isFinite(intent.price) && intent.price > 0) || !(Number.isFinite(intent.size) && intent.size > 0)) {
    return { triggered: false, refPrice: null };
  }
  const mark = snap.mark != null && Number.isFinite(snap.mark) && snap.mark > 0 ? snap.mark : null;
  if (intent.kind === "stop") {
    if (!mark) return { triggered: false, refPrice: null };
    const hit = intent.side === "long" ? mark >= intent.price * (1 - 1e-9) : mark <= intent.price * (1 + 1e-9);
    return { triggered: hit, refPrice: mark };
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
