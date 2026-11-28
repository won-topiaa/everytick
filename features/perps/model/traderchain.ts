/**
 * A Phoenix trader's account as the chain holds it, in the shape Phoenix's HTTP API gives (`/v1/trader/state`).
 *
 * Why: that API limits each host, and ours shares its budget with every trader's screen, the house page and the
 * order service; when it answers 429, positions vanished from the screen and a reduce-only close was refused as
 * "no open position". The same numbers are in the trader accounts on chain, which our own node serves without a
 * limit. Positions and collateral live there; resting orders and TP/SL triggers do not (they sit in each market's
 * book), so those still come from the API when it answers.
 *
 * Not for spline market makers: their fills settle into the account later, so the account lags what they hold
 * (read on 16 Nov: every account without splines matched the API to the lot; two with 47 and 18 spline markets did
 * not). `splines` says when an account has them, and the callers ask the API for those.
 *
 * Units: collateral in quote lots (1e6 a dollar), a position in base lots (10^baseLotsDecimals a unit) and its
 * virtual quote in quote lots; the entry is |virtual quote| / |size|.
 */
export const QUOTE_LOTS_PER_USD = 1e6;

export interface ChainSub {
  sub: number;
  /** markets where this account quotes with a spline (an automated liquidity curve) */
  splines?: number;
  collateralLots: bigint | number | string;
  /** SOL posted as collateral (Phoenix since 16 Sep 2026), in lamports */
  spotBalances?: { assetIndex: number; balance: string }[];
  solLamports?: bigint | number | string;
  /** `seq`: the position's sequence number; a take profit or a stop belongs to the position that carries the same one */
  positions: { assetId: number; baseLots: bigint | number | string; virtualQuoteLots: bigint | number | string; seq?: number }[];
}
/**
 * A take profit or a stop as the chain holds it. Phoenix keeps them in two kinds of account: one collection for each
 * trader account (the newer "conditional" orders) and one account for each trader account and market (the older
 * pair). Either way an entry is a price with a direction: it fires when the mark goes above it (`greater`) or below.
 * Read on 18 Nov 2026 for four positions of three traders: every trigger Phoenix's API listed was on chain with the
 * same trigger and execution ticks, under the position's sequence number.
 */
export interface ChainTrigger { assetId: number; seq: number; greater: boolean; triggerTicks: string; executionTicks: string; side: "bid" | "ask"; percent: number | null; conditional: boolean }
interface RawTrigger { triggerPrice: unknown; executionPrice: unknown; positionSequenceNumber: number; isActive: boolean; executionDirection: number; tradeSide: number }
const triggerOf = (t: RawTrigger, assetId: number, percent: number | null, conditional: boolean): ChainTrigger | null =>
  t && t.isActive && String(t.triggerPrice) !== "0" ? { assetId, seq: Number(t.positionSequenceNumber), greater: Number(t.executionDirection) === 0, triggerTicks: String(t.triggerPrice), executionTicks: String(t.executionPrice), side: Number(t.tradeSide) === 0 ? "bid" : "ask", percent, conditional } : null;
/** the triggers of a decoded conditional-order collection (rise's decodeConditionalOrderCollection) */
export function triggersOfCollection(c: { orders?: { assetId: number; isActive?: boolean; usePercent?: boolean; percent?: number; greaterTriggerOrder: RawTrigger; lessTriggerOrder: RawTrigger }[] }): ChainTrigger[] {
  return (c.orders || []).flatMap((o) => [o.greaterTriggerOrder, o.lessTriggerOrder].map((t) => triggerOf(t, Number(o.assetId), o.usePercent ? Number(o.percent) : null, true))).filter((t): t is ChainTrigger => !!t);
}
/** the triggers of a decoded stop account (rise's decodeStopLosses) */
export function triggersOfStops(s: { assetId: unknown; isInitialized?: boolean; stopLosses?: RawTrigger[] }): ChainTrigger[] {
  return (s.stopLosses || []).map((t) => triggerOf(t, Number(s.assetId), null, false)).filter((t): t is ChainTrigger => !!t);
}
interface ApiTrigger { trigger: { triggerPriceTicks: string; executionPriceTicks: string; side: "bid" | "ask"; usePercent?: boolean; percent?: number }; status: "active" }
/**
 * A position's triggers in the API's four lists. Which one is the take profit follows from the position's side: a
 * long takes profit above and stops below; a short the other way round.
 */
export function triggerLists(long: boolean, assetId: number, seq: number | undefined, all: ChainTrigger[]): Record<string, ApiTrigger[]> {
  const out: Record<string, ApiTrigger[]> = {};
  for (const t of all) {
    if (t.assetId !== assetId || (seq != null && t.seq !== seq)) continue;
    const profit = long ? t.greater : !t.greater;
    const key = (t.conditional ? "conditional" : "") + (profit ? (t.conditional ? "TakeProfitTriggers" : "takeProfitTriggers") : (t.conditional ? "StopLossTriggers" : "stopLossTriggers"));
    (out[key] ||= []).push({ trigger: { triggerPriceTicks: t.triggerTicks, executionPriceTicks: t.executionTicks, side: t.side, ...(t.percent != null ? { usePercent: true, percent: t.percent } : {}) }, status: "active" });
  }
  return out;
}
export interface AssetInfo { symbol: string; baseLotsDecimals: number }
export interface ApiPosition { symbol: string; basePositionLots: string; virtualQuotePositionLots: string; entryPriceUsd: string }
/** `spotCollaterals`: in the shape Phoenix's API answers it ({ symbol, balance in native units, decimals }) */
export interface ApiPendingTrigger { symbol: string; greater: boolean; triggerTicks: string; side: "bid" | "ask" }
export interface ApiSub {
  subaccountIndex: number;
  collateral: string;
  positions: ApiPosition[];
  orders: unknown[];
  spotCollaterals?: { symbol: string; balance: string; decimals: number }[];
  pendingTriggers?: ApiPendingTrigger[];
}
/** The asset index Phoenix gives native SOL among a trader's spot collaterals (rise: NATIVE_SOL_ASSET_INDEX, 0xFFFF0000). */
export const NATIVE_SOL_ASSET_INDEX = 0xffff0000;

export function snapshotOf(subs: ChainSub[], assets: Map<number, AssetInfo>, triggers?: Map<number, ChainTrigger[]>, registry: { assetIndex: number; symbol: string; decimals: number }[] = []): { snapshot: { subaccounts: ApiSub[] }; source: "chain"; splines: number } {
  const subaccounts = subs
    .slice()
    .sort((a, b) => a.sub - b.sub)
    .map((s): ApiSub => {
      const subTriggers = triggers?.get(s.sub) || [];
      const pendingTriggers = s.positions.flatMap((p) => {
        const a = assets.get(p.assetId);
        const lots = Number(p.baseLots);
        if (!a || lots !== 0 || !subTriggers.length) return [];
        return subTriggers
          .filter((t) => t.assetId === p.assetId && (p.seq == null || t.seq === p.seq || t.seq === 0))
          .map((t) => ({ symbol: a.symbol, greater: t.greater, triggerTicks: t.triggerTicks, side: t.side }));
      });
      return {
        subaccountIndex: s.sub,
        collateral: String(s.collateralLots),
        ...(s.spotBalances?.length ? { spotCollaterals: s.spotBalances.map(row => {
          const asset = registry.find(a => a.assetIndex === row.assetIndex);
          if (!asset) throw Error("Unknown Phoenix collateral");
          return { symbol: asset.symbol, decimals: asset.decimals, balance: row.balance };
        }).concat(s.solLamports && String(s.solLamports) !== "0" ? [{ symbol: "SOL", decimals: 9, balance: String(s.solLamports) }] : []) }
          : s.solLamports != null && String(s.solLamports) !== "0" ? { spotCollaterals: [{ symbol: "SOL", balance: String(s.solLamports), decimals: 9 }] } : {}),
        positions: s.positions.flatMap((p) => {
          const a = assets.get(p.assetId);
          const lots = Number(p.baseLots);
          if (!a || !lots) return [];
          const size = Math.abs(lots) / 10 ** a.baseLotsDecimals;
          const entry = Math.abs(Number(p.virtualQuoteLots)) / QUOTE_LOTS_PER_USD / size;
          return [{ symbol: a.symbol, basePositionLots: String(p.baseLots), virtualQuotePositionLots: String(p.virtualQuoteLots), entryPriceUsd: Number.isFinite(entry) ? String(+entry.toPrecision(10)) : "0", ...triggerLists(lots > 0, p.assetId, p.seq, subTriggers) }];
        }),
        orders: [],
        ...(pendingTriggers.length ? { pendingTriggers } : {}),
      };
    });
  return { snapshot: { subaccounts }, source: "chain", splines: subs.reduce((m, s) => Math.max(m, s.splines || 0), 0) };
}

/** The decoded account (rise's decodeTrader) reduced to what snapshotOf needs. */
export function chainSubOf(t: { traderSubaccountIndex: number; numMarketsWithSplines?: number; spotCollaterals?: { assetIndex: number; balance: unknown }[]; state?: { quoteLotCollateral?: unknown }; positions?: { entries?: { key: unknown; value: { baseLotPosition: unknown; virtualQuoteLotPosition: unknown; positionSequenceNumber?: unknown } }[] } }): ChainSub {
  return {
    sub: Number(t.traderSubaccountIndex) || 0,
    splines: Number(t.numMarketsWithSplines) || 0,
    collateralLots: String(t.state?.quoteLotCollateral ?? 0),
    spotBalances: (t.spotCollaterals || []).filter(c => Number(c.assetIndex) !== NATIVE_SOL_ASSET_INDEX && BigInt(String(c.balance)) > 0n).map(c => ({ assetIndex: Number(c.assetIndex), balance: String(c.balance) })),
    solLamports: String((t.spotCollaterals || []).find((c) => Number(c.assetIndex) === NATIVE_SOL_ASSET_INDEX)?.balance ?? 0),
    positions: (t.positions?.entries || []).map((e) => ({ assetId: Number(e.key), baseLots: String(e.value.baseLotPosition), virtualQuoteLots: String(e.value.virtualQuoteLotPosition), ...(e.value.positionSequenceNumber != null && Number.isFinite(Number(e.value.positionSequenceNumber)) ? { seq: Number(e.value.positionSequenceNumber) } : {}) })),
  };
}
