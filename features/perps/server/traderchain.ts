import "server-only";
/**
 * Phoenix trader accounts read from our own node (lib/server/rpc puts it first), in the API's shape
 * (features/perps/model/traderchain.ts says why). One read of all 101 subaccount addresses of a
 * wallet: our node answers it in a few milliseconds and has no per-host limit, unlike Phoenix's HTTP API.
 */
import { decodeConditionalOrderCollection, decodeGlobalTraderIndex, decodeOrderbook, decodeStopLosses, decodeTrader, getGlobalTraderIndexAddresses, getPhoenixConditionalOrdersAddress, getPhoenixStopLossAddress, getPhoenixTraderSubaccountAddress, PHOENIX_GLOBAL_CONFIGURATION_ADDRESS, PHOENIX_PROGRAM_ADDRESS } from "@ellipsis-labs/rise";
import { getMultiple } from "../../../lib/server/rpc";
import { ROLE } from "../../../lib/server/role";
import { chainSubOf, snapshotOf, triggersOfCollection, triggersOfStops, type AssetInfo, type ChainSub, type ChainTrigger } from "../model/traderchain";
import { collateralAssets } from "./collateral-assets";
import { live } from "./live";
import { ensureLiveMarkets } from "./marketlist";

/** 0 (cross) and up to 100 isolated: MAX_SUBACCOUNTS in the venue's SDK */
const SUBACCOUNTS = 101;

/** a wallet's subaccount addresses never change: derived once (about 50 ms) and kept */
const addrKept = new Map<string, Promise<string[]>>();
function addressesOf(authority: string): Promise<string[]> {
  let p = addrKept.get(authority);
  if (!p) {
    p = Promise.all(Array.from({ length: SUBACCOUNTS }, (_, i) => getPhoenixTraderSubaccountAddress({ authority: authority as never, traderPdaIndex: 0, subaccountIndex: i }).then(String)));
    if (addrKept.size > 5000) addrKept.clear();
    addrKept.set(authority, p);
    p.catch(() => addrKept.delete(authority));
  }
  return p;
}

/** asset id → symbol and lot decimals: the web process holds the markets; the worker asks it, once a minute */
type Asset = AssetInfo & { marketPubkey: string | null };
let assetsKept: { at: number; map: Map<number, Asset> } | null = null;
async function assets(): Promise<Map<number, Asset>> {
  if (assetsKept && Date.now() - assetsKept.at < 60_000 && assetsKept.map.size) return assetsKept.map;
  type Row = { assetId?: number; symbol: string; baseLotsDecimals: number; marketPubkey?: string | null };
  let rows: Row[] = [];
  if (ROLE === "worker") rows = (await ensureLiveMarkets()) as unknown as Row[];
  else rows = live().list() as unknown as Row[];
  const map = new Map(rows.filter((m) => Number.isInteger(m.assetId) && (m.assetId as number) >= 0).map((m) => [m.assetId as number, { symbol: m.symbol, baseLotsDecimals: m.baseLotsDecimals, marketPubkey: m.marketPubkey ?? null }]));
  if (map.size) assetsKept = { at: Date.now(), map };
  return map.size ? map : assetsKept?.map || map;
}

export interface ChainState {
  snapshot: { subaccounts: ReturnType<typeof snapshotOf>["snapshot"]["subaccounts"] }; source: "chain"; splines: number; slot: number;
  /** each subaccount's address and every market it has a position entry in (an entry stays while orders rest) */
  accounts: { sub: number; address: string; assetIds: number[] }[];
}

/** where a trader account's take profits and stops are kept: derived once (a few ms each) and kept */
const derived = new Map<string, Promise<string>>();
function derive(key: string, make: () => Promise<unknown>): Promise<string> {
  let p = derived.get(key);
  if (!p) { if (derived.size > 20_000) derived.clear(); p = make().then(String); derived.set(key, p); p.catch(() => derived.delete(key)); }
  return p;
}
/**
 * The take profits and stops of the positions in `subs`, by subaccount. One read: each account's collection of
 * conditional orders, and the older stop account of each market it holds. Failing to read them leaves the positions
 * without exits shown; it does not fail the account.
 */
async function triggersFor(subs: ChainSub[], addressOf: (sub: number) => string): Promise<Map<number, ChainTrigger[]>> {
  const out = new Map<number, ChainTrigger[]>();
  const asks: { sub: number; kind: "collection" | "stops"; address: Promise<string> }[] = [];
  for (const s of subs) {
    if (!s.positions.length) continue;
    const held = s.positions.filter((p) => Number(p.baseLots) !== 0);
    const trader = addressOf(s.sub);
    // Read conditional-order collection whenever the subaccount has any market entry (including unfilled limit orders with attached TP/SL)
    asks.push({ sub: s.sub, kind: "collection", address: derive("c:" + trader, () => getPhoenixConditionalOrdersAddress({ traderAccount: trader as never })) });
    for (const p of held) asks.push({ sub: s.sub, kind: "stops", address: derive("s:" + trader + ":" + p.assetId, () => getPhoenixStopLossAddress({ traderAccount: trader as never, assetId: BigInt(p.assetId) })) });
  }
  if (!asks.length) return out;
  try {
    const { data } = await getMultiple(await Promise.all(asks.map((a) => a.address)));
    data.forEach((buf, k) => {
      if (!buf) return;
      try {
        const found = asks[k].kind === "collection" ? triggersOfCollection(decodeConditionalOrderCollection(new Uint8Array(buf)) as never) : triggersOfStops(decodeStopLosses(new Uint8Array(buf)) as never);
        if (found.length) out.set(asks[k].sub, [...(out.get(asks[k].sub) || []), ...found]);
      } catch { /* not such an account */ }
    });
  } catch { /* the exits are not shown this time */ }
  return out;
}

/**
 * Which of a wallet's 101 subaccounts exist. Nearly every wallet has one or two; reading all 101 addresses on every
 * poll was two RPC calls (the node takes 100 addresses a call) to learn the same thing. The ones that exist are
 * remembered and read alone; all 101 are read again every 20 s, and at once when the caller says something has just
 * been done (`fresh`: a first isolated position makes a new subaccount).
 */
const known = new Map<string, { at: number; idx: number[] }>();
const RESCAN_MS = 20_000;

/** The wallet's Phoenix account from chain; { subaccounts: [] } when it has none. Throws when the chain cannot be read. */
export async function traderFromChain(authority: string, only?: number[], fresh = false): Promise<ChainState> {
  const all = await addressesOf(authority);
  const k = known.get(authority), whole = !!only?.length || fresh || !k || Date.now() - k.at > RESCAN_MS;
  const idx = only?.length ? only.filter((i) => i >= 0 && i < SUBACCOUNTS) : whole ? all.map((_, i) => i) : k!.idx;
  const [{ slot, data }, map] = await Promise.all([getMultiple(idx.map((i) => all[i]), fresh ? "processed" : "confirmed"), assets()]);
  const subs: ChainSub[] = [];
  const accounts: ChainState["accounts"] = [];
  const there: number[] = [];
  data.forEach((buf, j) => {
    if (!buf) return;
    try {
      const c = chainSubOf(decodeTrader(new Uint8Array(buf)) as never);
      subs.push(c); there.push(idx[j]);
      accounts.push({ sub: c.sub, address: all[idx[j]], assetIds: c.positions.map((p) => p.assetId) });
    } catch { /* not a trader account */ }
  });
  if (!only?.length && whole) { if (known.size > 20_000) known.clear(); known.set(authority, { at: Date.now(), idx: there.includes(0) ? there : [0, ...there] }); }
  const [triggers, collat] = await Promise.all([
    triggersFor(subs, (sub) => accounts.find((a) => a.sub === sub)!.address),
    subs.some((s) => s.spotBalances?.length) ? collateralAssets().catch(() => []) : Promise.resolve([]),
  ]);
  return { ...snapshotOf(subs, map, triggers, collat), slot, accounts };
}

/**
 * One reading of an account for everyone who asks within `ttl`: the ticket, the positions block, the chart's lines
 * and the portfolio of one trader, and every tab they have open, used to read the chain each for itself.
 */
const snaps = new Map<string, { at: number; p: Promise<ChainState> }>();
export function traderSnapshot(authority: string, fresh = false, ttl = 700): Promise<ChainState> {
  const hit = snaps.get(authority), now = Date.now();
  if (hit && !fresh && now - hit.at < ttl) return hit.p;
  const p = traderFromChain(authority, undefined, fresh);
  if (snaps.size > 5000) for (const [key, v] of snaps) if (now - v.at > 5000) snaps.delete(key);
  snaps.set(authority, { at: now, p });
  p.catch(() => { if (snaps.get(authority)?.p === p) snaps.delete(authority); });
  return p;
}

/*
 * Resting orders, from the books on chain.
 *
 * A book entry names its trader by a number: the trader account's node in Phoenix's global trader index (GTI). The
 * venue's SDK decodes the GTI, header and overflow accounts together (decodeGlobalTraderIndex, since rise 0.7.11),
 * giving each trader account's node. Checked on 16 Nov 2026 against Phoenix's own API for 14 traders on the BTC
 * book: every order the API listed was on chain under that trader's node, with the same sequence number, price
 * and size. And all 96 traders with orders on six books had a position entry for that market (with or without a
 * position), so a trader's entries say which books to read. A trader account that is not in the GTI holds no orders
 * in any book (the SDK: only active traders are there).
 */
let indexKept: { at: number; byAddress: Map<string, number> } | null = null;
let gtiAddresses: { at: number; list: string[] } | null = null;
const lookup = {
  fetchAccount: async (address: unknown) => {
    const { data } = await getMultiple([String(address)]);
    if (!data[0]) throw new Error("account not found");
    return { data: new Uint8Array(data[0]) };
  },
  addresses: { globalConfigurationAddress: PHOENIX_GLOBAL_CONFIGURATION_ADDRESS, phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS },
};
async function traderIndex(fresh = false) {
  if (!fresh && indexKept && Date.now() - indexKept.at < 5000) return indexKept;
  // the GTI's accounts change only when it grows: asked for again every ten minutes
  if (!gtiAddresses || Date.now() - gtiAddresses.at > 600_000) gtiAddresses = { at: Date.now(), list: (await getGlobalTraderIndexAddresses(lookup as never)).map(String) };
  const { data } = await getMultiple(gtiAddresses.list, fresh ? "processed" : "confirmed");
  if (data.some((d) => !d)) throw new Error("trader index account missing");
  const gti = decodeGlobalTraderIndex(data.map((d) => new Uint8Array(d!)));
  if (gti.header.numActiveArenas > gtiAddresses.list.length) { gtiAddresses = null; throw new Error("trader index grew"); }
  indexKept = { at: Date.now(), byAddress: new Map(gti.entries.map((e) => [String(e.trader), e.nodeIndex])) };
  return indexKept;
}

/** a market's book, read through our node and shared by everyone asking within 1.5 s */
const bookKept = new Map<string, { at: number; p: Promise<ReturnType<typeof decodeOrderbook> | null> }>();
function book(address: string, fresh = false) {
  const now = Date.now(), k = bookKept.get(address);
  if (!fresh && k && now - k.at < 1500) return k.p;
  const p = getMultiple([address], fresh ? "processed" : "confirmed").then(({ data }) => (data[0] ? decodeOrderbook(new Uint8Array(data[0])) : null));
  bookKept.set(address, { at: now, p });
  p.catch(() => bookKept.delete(address));
  return p;
}

export interface ChainOrder { side: "bid" | "ask"; priceUsd: string; sizeRemainingLots: string; orderSequenceNumber: string }
/** The wallet's resting orders by subaccount, in the API's shape ({symbol, orders}[]); complete says whether every subaccount could be read. */
export async function ordersFromChain(state: ChainState, fresh = false): Promise<{ bySub: Map<number, { symbol: string; orders: ChainOrder[] }[]>; complete: boolean }> {
  const [index, map] = await Promise.all([traderIndex(fresh), assets()]);
  const bySub = new Map<number, { symbol: string; orders: ChainOrder[] }[]>();
  let complete = true;
  const want = new Map<number, Set<number>>();
  for (const a of state.accounts) {
    if (!a.assetIds.length) continue;
    const id = index.byAddress.get(a.address);
    if (id == null) continue; // not an active trader: no orders on any book
    for (const asset of a.assetIds) { if (!want.has(asset)) want.set(asset, new Set()); want.get(asset)!.add(id); }
  }
  const idToSub = new Map(state.accounts.map((a) => [index.byAddress.get(a.address), a.sub]));
  await Promise.all([...want.entries()].map(async ([asset, ids]) => {
    const m = map.get(asset);
    if (!m?.marketPubkey) { complete = false; return; }
    const ob = await book(m.marketPubkey, fresh).catch(() => null);
    if (!ob) { complete = false; return; }
    const tick = Number(ob.header.tickSizeInQuoteLotsPerBaseLot) / 1e6 * 10 ** Number(ob.header.baseLotsDecimals);
    for (const [side, list] of [["bid", ob.bids], ["ask", ob.asks]] as const) {
      for (const e of list) {
        const id = e.order.traderPositionId.traderId;
        if (id == null || !ids.has(id)) continue;
        const sub = idToSub.get(id)!;
        const groups = bySub.get(sub) || [];
        let g = groups.find((x) => x.symbol === m.symbol);
        if (!g) { g = { symbol: m.symbol, orders: [] }; groups.push(g); bySub.set(sub, groups); }
        g.orders.push({ side, priceUsd: String(+(Number(e.orderId.priceInTicks) * tick).toPrecision(12)), sizeRemainingLots: String(e.order.numBaseLotsRemaining), orderSequenceNumber: String(e.orderId.orderSequenceNumber) });
      }
    }
  }));
  return { bySub, complete };
}
