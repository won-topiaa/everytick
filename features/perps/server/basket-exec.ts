import "server-only";
import { basketBySymbol, composeBasketRow } from "../model/baskets";
import { minOrderBaseFor } from "../model/ticketsize";
import { live } from "./live";

const RELAY_URL = (process.env.RELAY_URL || "http://127.0.0.1:" + (process.env.RELAY_PORT || "8791")).replace(/\/$/, "");
const SOL_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface BuiltBasketLeg {
  symbol: string;
  weight: number;
  side: "buy" | "sell";
  sizeUsd: number;
  quantity: number;
  mark: number;
  tx: string;
  sub: number;
  isolated: boolean;
}

export interface BuiltBasketResult {
  ok: boolean;
  code?: string;
  message?: string;
  symbol: string;
  side: "long" | "short";
  indexPrice: number | null;
  totalUsd: number;
  bundleable: boolean;
  legs: BuiltBasketLeg[];
}

async function callRelay(body: Record<string, unknown>, timeoutMs = 8000) {
  const r = await fetch(`${RELAY_URL}/tx`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const j = (await r.json().catch(() => null)) as {
    ok?: boolean;
    tx?: string;
    code?: string;
    message?: string;
    traderSubaccountIndex?: number;
  } | null;
  return { status: r.status, ok: r.ok && Boolean(j?.ok && j?.tx), data: j };
}

export async function buildBasketOpenTxs(params: {
  wallet: string;
  symbol: string;
  side: "long" | "short";
  sizeUsd: number;
  leverage: number;
  margin?: "cross" | "isolated";
  slippageBps?: number;
  positionAuthority?: string;
  feePayer?: string;
}): Promise<BuiltBasketResult> {
  const def = basketBySymbol(params.symbol);
  if (!def) {
    return { ok: false, message: "Unknown basket index.", symbol: params.symbol, side: params.side, indexPrice: null, totalUsd: 0, bundleable: false, legs: [] };
  }
  if (!SOL_ADDR.test(params.wallet || "")) {
    return { ok: false, message: "Connect a wallet first.", symbol: def.symbol, side: params.side, indexPrice: null, totalUsd: 0, bundleable: false, legs: [] };
  }
  const totalUsd = Number(params.sizeUsd);
  if (!(Number.isFinite(totalUsd) && totalUsd >= 5)) {
    return { ok: false, message: "Minimum basket order is $5.", symbol: def.symbol, side: params.side, indexPrice: null, totalUsd: 0, bundleable: false, legs: [] };
  }

  const hub = live();
  await hub.ensureStats().catch(() => undefined);
  const idxRow = composeBasketRow(def, hub.markets);
  if (!idxRow || !idxRow.mark) {
    return { ok: false, message: "Index pricing is warming up. Try again in a moment.", symbol: def.symbol, side: params.side, indexPrice: null, totalUsd, bundleable: false, legs: [] };
  }

  const leverage = Math.max(1, Math.min(idxRow.maxLeverage || 10, Math.round(Number(params.leverage) || 5)));
  const isolated = idxRow.isolatedOnly || params.margin === "isolated";
  const slipBps = Math.max(15, Math.min(500, Math.round(Number(params.slippageBps) || 80)));
  const slippage = Math.min(0.05, Math.max(0.001, slipBps / 10_000));
  const relaySide: "long" | "short" = params.side === "long" ? "long" : "short";
  const legDisplaySide: "buy" | "sell" = params.side === "long" ? "buy" : "sell";
  const useSession = Boolean(!isolated && params.positionAuthority && SOL_ADDR.test(params.positionAuthority));

  const built = await Promise.all(
    def.legs.map(async (leg) => {
      const m = hub.markets.get(leg.symbol);
      const legMark = m?.mark ?? m?.mid ?? 0;
      if (!m || !(legMark > 0)) {
        return { ok: false as const, code: "no-price", message: `${leg.symbol} mark price unavailable.` };
      }
      const legUsd = totalUsd * leg.weight;
      const minBase = minOrderBaseFor(m.baseLotsDecimals);
      const rawQty = legUsd / legMark;
      const qty = Math.max(minBase, rawQty);
      const legBook = hub.books.get(leg.symbol);
      const touchPrice = relaySide === "long" ? legBook?.asks?.[0]?.[0] : legBook?.bids?.[0]?.[0];
      const relayRes = await callRelay({
        kind: "market",
        authority: params.wallet,
        ...(useSession ? { positionAuthority: params.positionAuthority, feePayer: params.feePayer || params.positionAuthority } : {}),
        symbol: leg.symbol,
        side: relaySide,
        quantity: qty,
        mark: legMark,
        ...(touchPrice && touchPrice > 0 ? { touchPrice } : {}),
        leverage,
        margin: isolated ? "isolated" : "cross",
        slippage,
        subaccount: 0,
      });
      if (!relayRes.ok || !relayRes.data?.tx) {
        return {
          ok: false as const,
          code: relayRes.data?.code,
          message: relayRes.data?.message || `${leg.symbol} order could not be prepared.`,
        };
      }
      return {
        ok: true as const,
        leg: {
          symbol: leg.symbol,
          weight: leg.weight,
          side: legDisplaySide,
          sizeUsd: +(qty * legMark).toFixed(2),
          quantity: qty,
          mark: legMark,
          tx: relayRes.data.tx,
          sub: Number(relayRes.data.traderSubaccountIndex ?? 0),
          isolated,
        },
      };
    }),
  );

  const failed = built.find((b) => !b.ok);
  if (failed && !failed.ok) {
    return {
      ok: false,
      code: failed.code,
      message: failed.message,
      symbol: def.symbol,
      side: params.side,
      indexPrice: idxRow.mark,
      totalUsd,
      bundleable: false,
      legs: [],
    };
  }

  const legs = built.map((b) => (b as { ok: true; leg: BuiltBasketLeg }).leg);
  return {
    ok: true,
    symbol: def.symbol,
    side: params.side,
    indexPrice: idxRow.mark,
    totalUsd: +legs.reduce((s, l) => s + l.sizeUsd, 0).toFixed(2),
    bundleable: legs.length <= 5,
    legs,
  };
}

export async function buildBasketCloseTxs(params: {
  wallet: string;
  symbol: string;
  side: "long" | "short";
  fraction: number;
  legs: { symbol: string; side: "long" | "short"; size: number; sub: number; isolated: boolean }[];
  slippageBps?: number;
  positionAuthority?: string;
  feePayer?: string;
}): Promise<BuiltBasketResult> {
  if (!SOL_ADDR.test(params.wallet || "") || !Array.isArray(params.legs) || !params.legs.length) {
    return { ok: false, message: "No basket legs to close.", symbol: params.symbol, side: params.side, indexPrice: null, totalUsd: 0, bundleable: false, legs: [] };
  }
  const frac = Math.max(0.1, Math.min(1, Number(params.fraction) || 1));
  const slipBps = Math.max(25, Math.min(500, Math.round(Number(params.slippageBps) || 100)));
  const slippage = Math.min(0.05, Math.max(0.001, slipBps / 10_000));
  const useSession = Boolean(params.positionAuthority && SOL_ADDR.test(params.positionAuthority));
  const hub = live();

  const built = await Promise.all(
    params.legs.map(async (leg) => {
      const m = hub.markets.get(leg.symbol);
      const legMark = m?.mark ?? m?.mid ?? 0;
      const closeQty = Math.abs(leg.size) * frac;
      const relaySide: "long" | "short" = leg.side === "long" ? "short" : "long";
      const legDisplaySide: "buy" | "sell" = leg.side === "long" ? "sell" : "buy";
      const legBook = hub.books.get(leg.symbol);
      const touchPrice = relaySide === "long" ? legBook?.asks?.[0]?.[0] : legBook?.bids?.[0]?.[0];
      const relayRes = await callRelay({
        kind: "market",
        authority: params.wallet,
        ...(useSession && !leg.isolated ? { positionAuthority: params.positionAuthority, feePayer: params.feePayer || params.positionAuthority } : {}),
        symbol: leg.symbol,
        side: relaySide,
        quantity: closeQty,
        mark: legMark,
        ...(touchPrice && touchPrice > 0 ? { touchPrice } : {}),
        reduceOnly: true,
        margin: leg.isolated ? "isolated" : "cross",
        subaccount: leg.sub,
        slippage,
      });
      if (!relayRes.ok || !relayRes.data?.tx) {
        return { ok: false as const, code: relayRes.data?.code, message: relayRes.data?.message || `Could not close ${leg.symbol}.` };
      }
      return {
        ok: true as const,
        leg: {
          symbol: leg.symbol,
          weight: 1 / params.legs.length,
          side: legDisplaySide,
          sizeUsd: +(closeQty * legMark).toFixed(2),
          quantity: closeQty,
          mark: legMark,
          tx: relayRes.data.tx,
          sub: leg.sub,
          isolated: leg.isolated,
        },
      };
    }),
  );

  const failed = built.find((b) => !b.ok);
  if (failed && !failed.ok) {
    return { ok: false, code: failed.code, message: failed.message, symbol: params.symbol, side: params.side, indexPrice: null, totalUsd: 0, bundleable: false, legs: [] };
  }
  const legs = built.map((b) => (b as { ok: true; leg: BuiltBasketLeg }).leg);
  return {
    ok: true,
    symbol: params.symbol,
    side: params.side,
    indexPrice: null,
    totalUsd: +legs.reduce((s, l) => s + l.sizeUsd, 0).toFixed(2),
    bundleable: legs.length <= 5,
    legs,
  };
}
