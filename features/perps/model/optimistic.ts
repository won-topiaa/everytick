import type { Pos, Resting } from "./account.ts";

export interface OptimisticAction {
  id: string;
  owner: string;
  sig?: string;
  kind: "market" | "limit" | "stop" | "close" | "cancel" | "replace";
  symbol: string;
  side?: "long" | "short";
  size?: number;
  price?: number;
  leverage?: number;
  tp?: number | null;
  sl?: number | null;
  sub: number;
  isolated?: boolean;
  reduceOnly?: boolean;
  fraction?: number;
  orderId?: string;
  createdAt: number;
  state: "submitting" | "sent" | "landed" | "failed";
  landedAt?: number;
}

export interface MarkLookup {
  symbol: string;
  mark: number | null;
  maxLeverage?: number;
}

/**
 * Pure optimistic overlay for positions and resting orders.
 * Keeps the terminal feeling instant (<16ms on click) while real Solana settlement completes in ~350ms:
 *  - Cancel: immediately hides the order row being cancelled.
 *  - Limit / Stop: immediately prepends a pending resting order row.
 *  - Market open: immediately previews the new/updated position using live mark price.
 *  - Close: immediately hides (100%) or scales down (<100%) the position being closed.
 */
export function applyOptimistic(
  base: { positions: Pos[]; orders: Resting[] },
  actions: readonly OptimisticAction[],
  markets: readonly MarkLookup[],
  now = Date.now(),
): { positions: Pos[]; orders: Resting[] } {
  const active = actions.filter((a) => {
    if (a.state === "failed") return false;
    if (now - a.createdAt > 10_000) return false;
    if (a.state === "landed" && a.landedAt && now - a.landedAt > 2500) return false;
    return true;
  });
  if (!active.length) return base;

  const cancelledIds = new Set(active.filter((a) => a.kind === "cancel" && a.orderId).map((a) => a.orderId!));
  let orders: Resting[] = base.orders.filter((o) => !cancelledIds.has(o.id)).map((o) => ({ ...o }));
  let positions: Pos[] = base.positions.map((p) => ({ ...p }));

  const isBuySide = (s: string) => /bid|buy|long/i.test(s);

  for (const a of active) {
    if (a.kind === "replace" && a.orderId && a.price && a.price > 0) {
      orders = orders.map((o) =>
        o.id === a.orderId
          ? { ...o, price: a.price!, ...(a.size && a.size > 0 ? { size: a.size } : {}) }
          : o,
      );
    } else if ((a.kind === "limit" || a.kind === "stop") && a.size && a.size > 0 && a.price && a.price > 0 && a.side) {
      const optId = "opt:" + a.id;
      const wantBuy = a.side === "long";
      const matchPred = (o: Resting) =>
        !o.id.startsWith("opt:") &&
        o.symbol === a.symbol &&
        o.sub === a.sub &&
        isBuySide(o.side) === wantBuy &&
        Math.abs(o.price - a.price!) <= Math.max(1e-8, a.price! * 0.0005) &&
        Math.abs(o.size + o.filled - a.size!) <= Math.max(1e-8, a.size! * 0.02);
      const alreadyOnChain = a.state !== "submitting" && orders.some(matchPred);
      if (alreadyOnChain && (a.tp != null || a.sl != null)) {
        orders = orders.map((o) =>
          matchPred(o)
            ? { ...o, tp: o.tp ?? a.tp ?? null, sl: o.sl ?? a.sl ?? null }
            : o,
        );
      }
      if (!alreadyOnChain && !orders.some((o) => o.id === optId)) {
        orders = [
          {
            id: optId,
            sequence: "pending",
            symbol: a.symbol,
            side: wantBuy ? "buy" : "sell",
            price: a.price,
            size: a.size,
            filled: 0,
            sub: a.sub,
            ...(a.tp != null ? { tp: a.tp } : {}),
            ...(a.sl != null ? { sl: a.sl } : {}),
          },
          ...orders,
        ];
      }
    } else if (a.kind === "close") {
      const frac = Math.max(0, Math.min(1, a.fraction ?? 1));
      if (frac >= 0.999) {
        positions = positions.filter((p) => !(p.symbol === a.symbol && p.sub === a.sub));
      } else if (frac > 0) {
        positions = positions.map((p) => {
          if (p.symbol !== a.symbol || p.sub !== a.sub) return p;
          const keep = 1 - frac;
          const nextSize = p.size * keep;
          const nextValue = p.value != null ? p.value * keep : null;
          return { ...p, size: nextSize, value: nextValue, pnl: p.pnl != null ? p.pnl * keep : null };
        });
      }
    } else if (a.kind === "market" && !a.reduceOnly && a.size && a.size > 0 && a.side) {
      const mkt = markets.find((m) => m.symbol === a.symbol);
      const mark = mkt?.mark ?? a.price ?? null;
      const entry = a.price && a.price > 0 ? a.price : (mark ?? 0);
      const signed = a.side === "long" ? a.size : -a.size;
      const existing = !a.isolated ? positions.find((p) => p.symbol === a.symbol && p.sub === a.sub) : undefined;
      if (existing) {
        const nextSigned = (existing.side === "long" ? existing.size : -existing.size) + signed;
        if (Math.abs(nextSigned) < 1e-12) {
          positions = positions.filter((p) => p !== existing);
        } else {
          const nextSide: "long" | "short" = nextSigned > 0 ? "long" : "short";
          const nextAbs = Math.abs(nextSigned);
          existing.side = nextSide;
          existing.size = nextAbs;
          existing.value = mark != null ? nextAbs * mark : existing.value;
          if (a.tp != null) existing.tp = a.tp;
          if (a.sl != null) existing.sl = a.sl;
        }
      } else if (entry > 0) {
        const value = mark != null ? a.size * mark : a.size * entry;
        const lev = Math.max(1, a.leverage || mkt?.maxLeverage || 1);
        const margin = value / lev;
        positions = [
          {
            symbol: a.symbol,
            side: a.side,
            size: a.size,
            entry,
            mark,
            liq: null,
            margin,
            pnl: 0,
            tp: a.tp ?? null,
            sl: a.sl ?? null,
            sub: a.sub,
            isolated: !!a.isolated,
            value,
            held: margin,
            pnlPct: 0,
            lev,
          },
          ...positions,
        ];
      }
    }
  }

  return { positions, orders };
}
