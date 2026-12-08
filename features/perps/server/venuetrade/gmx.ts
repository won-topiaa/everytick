/**
 * GMX-Solana: markets, quotes, orders and positions, read from the chain and built with the venue's own SDK.
 *
 * An order here is one transaction signed by the trader's wallet that creates an order account; a GMX keeper
 * fills it at the oracle price a moment later and the collateral never leaves the program in between. Our fee
 * rides in the same transaction: GMX's own builder fee once our builder account can advertise one on chain (the
 * store caps it at zero today), a plain transfer to our treasury until then (see fee.ts).
 *
 * Objects handed out by the SDK are left to the garbage collector (the SDK frees them itself); several of its
 * calls take their argument over, and freeing by hand after that is a double free.
 */
import "server-only";
import crypto from "crypto";
import { PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { getMultiple, getProgramAccounts, rpc } from "../../../../lib/server/rpc";
import { gmxSdk, withNode, type GmxSdk } from "./gmxsdk";
import { liveBuilder } from "./gmxbuilder";
import { ownPrice, tokenPrices } from "./prices";
import { FEE_NOTE, feeLabel, venueFee, venueFeeIx, type VenueFee } from "./fee";
import { pickTip, TIP_SWQOS } from "../tips";
import {
  base58, decodeGmxTokenMap, fromGmxUnitPrice, fromGmxUsd, gmxMarketName, gmxUnitPrice, gmxUsd, GMX_ORDER_OWNER_OFFSET, GMX_POSITION_OWNER_OFFSET, GMX_USD, parseGmxName, pickGmxPools,
  readGmxOrder, readGmxPosition, refuseBuiltTx, roughLiq, worstPrice,
  type Built, type CloseRequest, type GmxPool, type GmxToken, type OpenRequest, type TradeMarket, type TradeQuote, type VenueOrder, type VenuePosition,
} from "@/features/perps/model/venuetrade";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", WSOL = "So11111111111111111111111111111111111111112";
/** the SDK's own minimum for the keeper */
const EXECUTION_LAMPORTS = 300_000;
const PRIORITY_MICRO_LAMPORTS = Math.max(0, Math.min(2_000_000, Number(process.env.GMX_PRIORITY_MICRO_LAMPORTS ?? 50_000)));
const disc = (name: string) => base58(crypto.createHash("sha256").update("account:" + name).digest().subarray(0, 8));

interface Pool extends GmxPool { symbol: string; data: Buffer }
interface State { at: number; program: string; store: string; tokens: Map<string, GmxToken>; picked: Map<string, Pool>; all: Map<string, Pool>; /** token map entries that are mints on Solana (the rest are names for an index price) */ real: Set<string> }
const gMem = globalThis as unknown as {
  __etGmxMem?: { state: State | null; loading: Promise<State> | null; statsKept: { at: number; rows: GmxRow[] } | null; statusErrAt: number };
};
const mem = (gMem.__etGmxMem ??= { state: null, loading: null, statsKept: null, statusErrAt: 0 });
const STATE_MS = 10 * 60_000;

async function load(sdk: GmxSdk): Promise<State> {
  const { id: program, store } = sdk.default_store_program();
  const [marketAccs, mapAccs] = await Promise.all([
    getProgramAccounts(program, [{ memcmp: { offset: 0, bytes: disc("Market") } }]),
    getProgramAccounts(program, [{ memcmp: { offset: 0, bytes: disc("TokenMapHeader") } }, { memcmp: { offset: 16, bytes: store } }]),
  ]);
  if (!mapAccs.length) throw new Error("GMX token map not found");
  const tokens = decodeGmxTokenMap(mapAccs[0].data);
  const pools: Pool[] = [];
  for (const a of marketAccs) {
    try {
      const m = sdk.Market.decode(a.data);
      const name = gmxMarketName(a.data), parsed = parseGmxName(name);
      const p = { name, address: a.pubkey, marketToken: m.market_token_address(), index: m.index_token_address(), long: m.long_token_address(), short: m.short_token_address(), supply: 0n, symbol: parsed?.symbol || name, data: a.data };
      // a market whose tokens the store does not list is not one of this store's
      if (parsed && tokens.has(p.index) && tokens.has(p.long) && tokens.has(p.short)) pools.push(p);
    } catch { /* an account of another shape */ }
  }
  const tokenKeys = [...tokens.keys()];
  const [mints, tokenAccs] = await Promise.all([getMultiple(pools.map((p) => p.marketToken)), getMultiple(tokenKeys)]);
  pools.forEach((p, i) => { const d = mints.data[i]; p.supply = d && d.length >= 44 ? d.readBigUInt64LE(36) : 0n; });
  const real = new Set(tokenKeys.filter((_, i) => (tokenAccs.data[i]?.length || 0) >= 82));
  return { at: Date.now(), program, store, tokens, picked: pickGmxPools(pools, USDC) as Map<string, Pool>, all: new Map(pools.map((p) => [p.marketToken, p])), real };
}
async function ready(): Promise<{ sdk: GmxSdk; s: State }> {
  const sdk = await gmxSdk();
  if (mem.state && Date.now() - mem.state.at < STATE_MS) return { sdk, s: mem.state };
  mem.loading ??= load(sdk).then((s) => (mem.state = s)).finally(() => { mem.loading = null; });
  // a refresh that fails keeps the list we had
  if (mem.state) { void mem.loading.catch(() => undefined); return { sdk, s: mem.state }; }
  return { sdk, s: await mem.loading };
}

interface Px { index: number; long: number; short: number }
/** Dollar prices of a pool's three tokens, or null when any is missing. */
async function pricesOf(s: State, pools: Pool[]): Promise<Map<string, Px>> {
  const want = new Map<string, GmxToken>();
  for (const p of pools) for (const t of [p.index, p.long, p.short]) want.set(t, s.tokens.get(t)!);
  const usd = await tokenPrices([...want.entries()].map(([key, t]) => ({ key, name: t.name, pyth: t.pyth })));
  const out = new Map<string, Px>();
  for (const p of pools) { const index = usd.get(p.index), long = usd.get(p.long), short = usd.get(p.short); if (index && long && short) out.set(p.marketToken, { index, long, short }); }
  return out;
}
const sdkPrices = (s: State, p: Pool, px: Px) => {
  const v = (usd: number, token: string) => { const u = gmxUnitPrice(usd, s.tokens.get(token)!.decimals); return { min: u, max: u }; };
  return { index_token: v(px.index, p.index), long_token: v(px.long, p.long), short_token: v(px.short, p.short) };
};

export type GmxRow = TradeMarket & {
  oiUsd: number;
  oiLongUsd: number;
  oiShortUsd: number;
  longAvailableUsd: number;
  shortAvailableUsd: number;
  poolLongUsd: number;
  poolShortUsd: number;
  fundingYearLong: number;
  fundingYearShort: number;
  borrowYearLong: number;
  borrowYearShort: number;
  ownPrice: boolean;
};
/** The token itself on Solana, when the market's underlying is one (BONK, WIF…): its spot candles chart the market. */
function realMint(s: State, symbol: string): string | null {
  for (const [mint, t] of s.tokens) if (s.real.has(mint) && (t.name === symbol || t.name === "W" + symbol) && t.name !== "USDC" && t.name !== "USDT") return mint;
  return null;
}
/** One row per symbol (the deepest USDC pool), with the leverage limit, open interest, available liquidity and funding the pool reports. */
export async function gmxMarkets(): Promise<GmxRow[]> {
  if (mem.statsKept && Date.now() - mem.statsKept.at < 15_000) return mem.statsKept.rows;
  const { sdk, s } = await ready();
  const pools = [...s.picked.values()];
  const px = await pricesOf(s, pools);
  const rows: GmxRow[] = [];
  for (const p of pools) {
    const pr = px.get(p.marketToken);
    if (!pr || p.supply === 0n) continue;
    let maxLeverage: number | null = null, oiUsd = 0, oiLongUsd = 0, oiShortUsd = 0;
    let longAvailableUsd = 0, shortAvailableUsd = 0, poolLongUsd = 0, poolShortUsd = 0;
    let fundingYearLong = 0, fundingYearShort = 0, borrowYearLong = 0, borrowYearShort = 0;
    try {
      const st = withNode(() => {
        const market = sdk.Market.decode(p.data), model = market.to_model(p.supply);
        return model.status({ prices: sdkPrices(s, p, pr) });
      });
      const f = st.min_collateral_factor_for_long > st.min_collateral_factor_for_short ? st.min_collateral_factor_for_long : st.min_collateral_factor_for_short;
      if (f > 0n) maxLeverage = Math.floor(Number(GMX_USD * 10n / f)) / 10;
      oiLongUsd = fromGmxUsd(st.open_interest_for_long);
      oiShortUsd = fromGmxUsd(st.open_interest_for_short);
      oiUsd = oiLongUsd + oiShortUsd;
      const longRem = st.max_reserve_value_for_long > st.reserved_value_for_long ? st.max_reserve_value_for_long - st.reserved_value_for_long : 0n;
      const shortRem = st.max_reserve_value_for_short > st.reserved_value_for_short ? st.max_reserve_value_for_short - st.reserved_value_for_short : 0n;
      const stAny = st as unknown as Record<string, bigint | undefined>;
      const maxOiL = typeof stAny.max_open_interest_for_long === "bigint" && stAny.max_open_interest_for_long > 0n
        ? (stAny.max_open_interest_for_long > st.open_interest_for_long ? fromGmxUsd(stAny.max_open_interest_for_long - st.open_interest_for_long) : 0)
        : Infinity;
      const maxOiS = typeof stAny.max_open_interest_for_short === "bigint" && stAny.max_open_interest_for_short > 0n
        ? (stAny.max_open_interest_for_short > st.open_interest_for_short ? fromGmxUsd(stAny.max_open_interest_for_short - st.open_interest_for_short) : 0)
        : Infinity;
      const pvL = st.pool_value_without_pnl_for_long as unknown as { min?: bigint; max?: bigint };
      const pvS = st.pool_value_without_pnl_for_short as unknown as { min?: bigint; max?: bigint };
      poolLongUsd = pvL?.min != null ? fromGmxUsd(pvL.min) : fromGmxUsd(longRem);
      poolShortUsd = pvS?.min != null ? fromGmxUsd(pvS.min) : fromGmxUsd(shortRem);
      longAvailableUsd = Math.max(0, Math.min(fromGmxUsd(longRem), maxOiL, poolLongUsd > 0 ? poolLongUsd : Infinity));
      shortAvailableUsd = Math.max(0, Math.min(fromGmxUsd(shortRem), maxOiS, poolShortUsd > 0 ? poolShortUsd : Infinity));
      fundingYearLong = Number(st.funding_rate_per_second_for_long) / 1e20 * 31_536_000;
      fundingYearShort = Number(st.funding_rate_per_second_for_short) / 1e20 * 31_536_000;
      borrowYearLong = Math.max(0, Number(st.borrowing_rate_per_second_for_long) / 1e20 * 31_536_000);
      borrowYearShort = Math.max(0, Number(st.borrowing_rate_per_second_for_short) / 1e20 * 31_536_000);
    } catch (e) {
      if (Date.now() - mem.statusErrAt > 60_000) {
        mem.statusErrAt = Date.now();
        console.warn("[gmx] status " + p.symbol + ": " + String((e as Error)?.message ?? e).slice(0, 200));
      }
    }
    rows.push({
      venue: "gmx", id: p.marketToken, symbol: p.symbol, name: p.name, price: pr.index,
      // a little under the venue's limit: an order sized at the very limit is refused once its fees are taken
      maxLeverage: maxLeverage ? Math.max(1, Math.min(100, Math.floor(maxLeverage * 0.9))) : 20,
      minCollateralUsd: 0.1, pay: p.long === WSOL ? ["USDC", "SOL"] : ["USDC"],
      oiUsd, oiLongUsd, oiShortUsd, longAvailableUsd, shortAvailableUsd, poolLongUsd, poolShortUsd,
      fundingYearLong, fundingYearShort, borrowYearLong, borrowYearShort, ownPrice: ownPrice(p.index),
      chartMint: realMint(s, p.symbol), fundingYear: fundingYearLong,
    });
  }
  mem.statsKept = { at: Date.now(), rows };
  return rows;
}
export async function gmxDepths(): Promise<GmxRow[]> { return gmxMarkets(); }

/**
 * The builder fee for an order (gmxbuilder.ts): our builder's user account and the rate it advertises, only when it
 * is set up (account, rate, vaults). The order checkpoints the user account (not the wallet: GMX takes the user
 * account here; passing the wallet made every order fall back to no fee) and the exact rate.
 */
async function builderFee(_s: State): Promise<{ builder: string; factor: bigint } | null> {
  const b = await liveBuilder();
  return b ? { builder: b.user, factor: b.factor } : null;
}

function reasonOf(logs: string[] | null | undefined, err: unknown): string {
  const raw = logs || [];
  const all = raw.join("\n");
  if (/insufficient lamports/i.test(all)) return "Not enough SOL in the wallet for this order and its fees.";
  if (/insufficient funds/i.test(all)) return "Not enough of the collateral token in the wallet.";
  const line = [...raw].reverse().find((l) => /Error Message:|Error Code:/.test(l));
  const msg = line
    ? line.replace(/^.*Error Message:\s*/, "").replace(/^.*Error Code:\s*/, "").replace(/\. Error Number:.*$/, "").trim().replace(/[.!?]*$/, "")
    : null;
  return msg ? "GMX refused the order: " + msg + "." : "GMX rejected this order on chain.";
}
async function simulate(b64: string): Promise<string | null> {
  const r = await rpc<{ value: { err: unknown; logs: string[] | null } }>("simulateTransaction", [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }], 8000);
  return r.value.err ? reasonOf(r.value.logs, r.value.err) : null;
}
/**
 * One order → one unsigned transaction, checked: paid by the trader, only GMX and standard programs. `extra`
 * (our fee, the delivery tip) is appended when it still fits; the order itself never waits on it.
 */
function single(group: { serialize(): number[][][] }, wallet: string, extra: TransactionInstruction[] = []): { tx: string; extras: boolean } {
  const txs = group.serialize().flat();
  if (txs.length !== 1) throw new Error("This order needs more than one transaction here. Try USDC as collateral.");
  let raw: Uint8Array = Uint8Array.from(txs[0]);
  let tx = VersionedTransaction.deserialize(raw);
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  if (tx.message.header.numRequiredSignatures !== 1) throw new Error("The order needs a signer we do not have.");
  const bad = refuseBuiltTx("gmx", wallet, keys[0], tx.message.compiledInstructions.map((i) => keys[i.programIdIndex]));
  if (bad) throw new Error(bad);
  let extras = false;
  if (extra.length && !tx.message.addressTableLookups.length) {
    try {
      const msg = TransactionMessage.decompile(tx.message);
      msg.instructions.push(...extra);
      const bytes = new VersionedTransaction(msg.compileToV0Message()).serialize();
      if (bytes.length <= 1232) { raw = bytes; tx = VersionedTransaction.deserialize(raw); extras = true; }
    } catch { /* sent as the SDK built it */ }
  }
  return { tx: Buffer.from(raw).toString("base64"), extras };
}
const tipIx = (wallet: string) => SystemProgram.transfer({ fromPubkey: new PublicKey(wallet), toPubkey: new PublicKey(pickTip()), lamports: TIP_SWQOS });
/** Our fee for an order of this size when no builder fee is charged on chain, priced in SOL. */
async function ownFee(s: State, sizeUsd: number, builderOn: boolean): Promise<VenueFee | null> {
  if (builderOn) return null;
  const sol = s.tokens.get(WSOL);
  const usd = sol ? (await tokenPrices([{ key: WSOL, name: sol.name, pyth: sol.pyth }])).get(WSOL) ?? null : null;
  return venueFee(sizeUsd, usd);
}
const blockhash = async () => (await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 6000)).value.blockhash;

export async function gmxOpen(r: OpenRequest, opts?: { blockhash?: string }): Promise<Built> {
  const { sdk, s } = await ready();
  const p = s.all.get(r.market);
  if (!p || s.picked.get(p.symbol)?.marketToken !== p.marketToken) throw new Error("This market is not available on GMX.");
  const collateral = r.pay === "SOL" ? WSOL : USDC;
  if (collateral !== p.long && collateral !== p.short) throw new Error("This GMX market takes USDC as collateral.");
  const px = (await pricesOf(s, [p])).get(p.marketToken);
  if (!px) throw new Error("No price for this market right now.");
  const payUsd = r.amount * (collateral === p.long ? px.long : px.short);
  const sizeUsd = payUsd * r.leverage;
  const dec = s.tokens.get(p.index)!.decimals, payDec = s.tokens.get(collateral)!.decimals;
  const wantLimit = r.orderType === "limit" && Number(r.limitPrice) > 0 && Number.isFinite(Number(r.limitPrice));
  const limitPx = wantLimit ? Number(r.limitPrice) : null;
  const isMarketableLimit = limitPx != null && (r.side === "long" ? limitPx >= px.index : limitPx <= px.index);
  const isRestingLimit = limitPx != null && !isMarketableLimit;
  const entryPx = isRestingLimit ? limitPx! : px.index;
  const worst = isMarketableLimit
    ? limitPx!
    : isRestingLimit
      ? worstPrice(limitPx!, r.side, Math.max(10, Math.min(200, r.slippageBps)), true)
      : worstPrice(px.index, r.side, r.slippageBps, true);
  const fee = await builderFee(s);
  const own = await ownFee(s, sizeUsd, !!fee);
  const bh = opts?.blockhash || await blockhash();
  const extra = [...(own ? [venueFeeIx(new PublicKey(r.wallet), own)] : []), tipIx(r.wallet)];
  const orderKind = isRestingLimit ? "LimitIncrease" : "MarketIncrease";
  const order = (withFee: boolean) => sdk.create_orders(orderKind, [{
    market_token: p.marketToken,
    is_long: r.side === "long",
    size: gmxUsd(sizeUsd),
    amount: BigInt(Math.max(1, Math.round(r.amount * 10 ** payDec))),
    ...(isRestingLimit ? { trigger_price: gmxUnitPrice(limitPx!, dec) } : {}),
    acceptable_price: gmxUnitPrice(worst, dec),
    nonce: new PublicKey(crypto.randomBytes(32)).toBase58() as never,
  }], {
    recent_blockhash: bh, payer: r.wallet, collateral_or_swap_out_token: collateral, pay_token: collateral,
    hints: new Map([[p.marketToken, { long_token: p.long, short_token: p.short }]]),
    compute_unit_price_micro_lamports: PRIORITY_MICRO_LAMPORTS,
    ...(withFee && fee ? { set_builder_fee: { builder: fee.builder, expected_factor: fee.factor } } : {}),
  });
  const build = (withFee: boolean) => single(withNode(() => order(withFee)), r.wallet, extra);
  let made = build(true), feeOn = !!fee;
  let bad = await simulate(made.tx);
  // a builder fee that does not go through must never be what stops a trade
  if (bad && fee && !/Not enough/.test(bad)) { const plain = build(false); const again = await simulate(plain.tx); if (!again) { made = plain; feeOn = false; bad = null; } }
  // nor may our own fee or delivery tip: an order that only fails with them goes out without
  if (bad && own) { const bare = single(withNode(() => order(feeOn)), r.wallet, [tipIx(r.wallet)]); if (!(await simulate(bare.tx))) { made = { tx: bare.tx, extras: false }; bad = null; } }
  if (bad && /Not enough SOL/i.test(bad)) { const rawTx = single(withNode(() => order(feeOn)), r.wallet, []); if (!(await simulate(rawTx.tx))) { made = { tx: rawTx.tx, extras: false }; bad = null; } }
  if (bad) throw new Error(bad);
  const tx = made.tx, taken = own && made.extras ? own : null;
  const quote: TradeQuote = {
    venue: "gmx", market: p.marketToken, symbol: p.symbol, side: r.side, price: entryPx, worst, sizeUsd, collateralUsd: payUsd, leverage: r.leverage, liq: roughLiq(entryPx, r.side, r.leverage),
    fees: [
      { label: "GMX order fee", usd: null, text: "taken at fill" },
      ...(feeOn && fee ? [{ label: "everytick fee", usd: sizeUsd * Number(fee.factor) / 1e20 }] : []),
      ...(taken ? [{ label: feeLabel(taken), usd: taken.usd }] : []),
      { label: "Keeper", usd: null, text: (EXECUTION_LAMPORTS / 1e9).toFixed(4) + " SOL" },
    ],
    notes: [
      isRestingLimit
        ? "On-chain limit order rests on GMX until the oracle reaches your limit price. Cancelling returns collateral and refundable order deposit to your wallet." + (taken ? " " + FEE_NOTE : "")
        : "A GMX keeper fills the order at the oracle price within a few seconds. If it cannot fill inside your price limit the order is cancelled and the collateral returns to your wallet." + (taken ? " " + FEE_NOTE : ""),
    ],
  };
  return { quote, tx, submit: "send" };
}

export async function gmxClose(r: CloseRequest, opts?: { fraction?: number; blockhash?: string }): Promise<Built> {
  const { sdk, s } = await ready();
  const acc = await getMultiple([r.position]);
  const pos = acc.data[0] ? readGmxPosition(acc.data[0]) : null;
  if (!pos || pos.sizeUsd === 0n) throw new Error("This position is already closed.");
  if (pos.owner !== r.wallet) throw new Error("This position belongs to another wallet.");
  const p = s.all.get(pos.marketToken);
  if (!p) throw new Error("This position's market is not listed.");
  const px = (await pricesOf(s, [p])).get(p.marketToken);
  if (!px) throw new Error("No price for this market right now.");
  const dec = s.tokens.get(p.index)!.decimals;
  const worst = worstPrice(px.index, pos.side, r.slippageBps, false);
  const fee = await builderFee(s);
  const frac = opts?.fraction != null ? Math.max(0.01, Math.min(1, opts.fraction)) : 1;
  const closeRaw = frac >= 0.995 ? pos.sizeUsd : (pos.sizeUsd * BigInt(Math.round(frac * 10_000))) / 10_000n;
  const sizeUsd = fromGmxUsd(closeRaw);
  const own = await ownFee(s, sizeUsd, !!fee);
  const bh = opts?.blockhash || await blockhash();
  const extra = [...(own ? [venueFeeIx(new PublicKey(r.wallet), own)] : []), tipIx(r.wallet)];
  const order = (withFee: boolean) => sdk.create_orders("MarketDecrease", [{
    market_token: p.marketToken, is_long: pos.side === "long", size: closeRaw, amount: 0n,
    acceptable_price: gmxUnitPrice(worst, dec), nonce: new PublicKey(crypto.randomBytes(32)).toBase58() as never,
  }], {
    recent_blockhash: bh, payer: r.wallet, collateral_or_swap_out_token: pos.collateralToken,
    hints: new Map([[p.marketToken, { long_token: p.long, short_token: p.short }]]),
    compute_unit_price_micro_lamports: PRIORITY_MICRO_LAMPORTS,
    ...(withFee && fee ? { set_builder_fee: { builder: fee.builder, expected_factor: fee.factor } } : {}),
  });
  const build = (withFee: boolean) => single(withNode(() => order(withFee)), r.wallet, extra);
  let made = build(true), feeOn = !!fee;
  let bad = await simulate(made.tx);
  if (bad && fee && !/Not enough/.test(bad)) { const plain = build(false); const again = await simulate(plain.tx); if (!again) { made = plain; feeOn = false; bad = null; } }
  // nor may our own fee or delivery tip: an order that only fails with them goes out without
  if (bad && own) { const bare = single(withNode(() => order(feeOn)), r.wallet, [tipIx(r.wallet)]); if (!(await simulate(bare.tx))) { made = { tx: bare.tx, extras: false }; bad = null; } }
  if (bad && /Not enough SOL/i.test(bad)) { const rawTx = single(withNode(() => order(feeOn)), r.wallet, []); if (!(await simulate(rawTx.tx))) { made = { tx: rawTx.tx, extras: false }; bad = null; } }
  if (bad) throw new Error(bad);
  const tx = made.tx, taken = own && made.extras ? own : null;
  return {
    quote: {
      venue: "gmx", market: p.marketToken, symbol: p.symbol, side: pos.side, price: px.index, worst, sizeUsd, collateralUsd: 0, leverage: 0, liq: null,
      fees: [{ label: "GMX order fee", usd: null, text: "taken at fill" }, ...(feeOn && fee ? [{ label: "everytick fee", usd: sizeUsd * Number(fee.factor) / 1e20 }] : []), ...(taken ? [{ label: feeLabel(taken), usd: taken.usd }] : []), { label: "Keeper", usd: null, text: (EXECUTION_LAMPORTS / 1e9).toFixed(4) + " SOL" }],
      notes: ["A GMX keeper closes the position at the oracle price within a few seconds; the collateral and any profit return to your wallet." + (taken ? " " + FEE_NOTE : "")],
    },
    tx, submit: "send",
  };
}

export async function gmxPositions(wallet: string): Promise<VenuePosition[]> {
  const { sdk, s } = await ready();
  const accs = await getProgramAccounts(s.program, [{ memcmp: { offset: 0, bytes: disc("Position") } }, { memcmp: { offset: GMX_POSITION_OWNER_OFFSET, bytes: wallet } }]);
  const open = accs.map((a) => ({ a, pos: readGmxPosition(a.data) })).filter((x): x is { a: typeof accs[number]; pos: NonNullable<ReturnType<typeof readGmxPosition>> } => !!x.pos && x.pos.sizeUsd > 0n);
  if (!open.length) return [];
  const pools = [...new Set(open.map((x) => x.pos.marketToken))].map((t) => s.all.get(t)).filter((p): p is Pool => !!p);
  // pool state as of now: fees owed by a position depend on it
  const [fresh, px] = await Promise.all([getMultiple(pools.flatMap((p) => [p.address, p.marketToken])), pricesOf(s, pools)]);
  const now = new Map<string, { data: Buffer; supply: bigint }>();
  pools.forEach((p, i) => { const d = fresh.data[i * 2], m = fresh.data[i * 2 + 1]; if (d && m) now.set(p.marketToken, { data: d, supply: m.readBigUInt64LE(36) }); });
  const out: VenuePosition[] = [];
  for (const { a, pos } of open) {
    const p = s.all.get(pos.marketToken);
    const col = s.tokens.get(pos.collateralToken);
    const row: VenuePosition = { venue: "gmx", id: a.pubkey, market: pos.marketToken, symbol: p?.symbol || "?", side: pos.side, sizeUsd: fromGmxUsd(pos.sizeUsd), collateralUsd: null, collateralToken: col?.name.replace(/^W(?=SOL|BTC|ETH)/, "") || null, entry: null, mark: null, liq: null, pnlUsd: null, leverage: null };
    const pr = p ? px.get(p.marketToken) : undefined, f = p ? now.get(p.marketToken) : undefined;
    if (p && pr && f) {
      try {
        const dec = s.tokens.get(p.index)!.decimals;
        const market = sdk.Market.decode(f.data), model = market.to_model(f.supply), position = sdk.Position.decode(a.data), pm = position.to_model(model);
        const st = pm.status(sdkPrices(s, p, pr));
        row.entry = fromGmxUnitPrice(st.entry_price, dec); row.mark = pr.index;
        row.collateralUsd = fromGmxUsd(st.collateral_value); row.pnlUsd = fromGmxUsd(st.pending_pnl);
        row.liq = st.liquidation_price != null ? fromGmxUnitPrice(st.liquidation_price, dec) : null;
        row.leverage = st.leverage != null ? Number(st.leverage / 10n ** 16n) / 1e4 : null;
      } catch { /* the row still shows its size and can be closed */ }
    }
    out.push(row);
  }
  return out;
}

export async function gmxOrders(wallet: string): Promise<VenueOrder[]> {
  const { s } = await ready();
  const accs = await getProgramAccounts(s.program, [
    { memcmp: { offset: 0, bytes: disc("Order") } },
    { memcmp: { offset: GMX_ORDER_OWNER_OFFSET, bytes: wallet } },
  ]);
  const open = accs
    .map((a) => ({ pubkey: a.pubkey, ord: readGmxOrder(a.data) }))
    .filter((x): x is { pubkey: string; ord: NonNullable<ReturnType<typeof readGmxOrder>> } => !!x.ord && x.ord.owner === wallet);
  if (!open.length) return [];
  const pools = [...new Set(open.map((x) => x.ord.marketToken))].map((t) => s.all.get(t)).filter((p): p is Pool => !!p);
  const px = pools.length ? await pricesOf(s, pools) : new Map<string, Px>();
  const out: VenueOrder[] = [];
  for (const { pubkey, ord } of open) {
    const p = s.all.get(ord.marketToken);
    if (!p) continue;
    const idxTok = s.tokens.get(p.index);
    if (!idxTok) continue;
    const colMint = ord.collateralToken ?? ord.initialCollateralToken ?? ord.finalOutputToken ?? null;
    const colTok = colMint ? s.tokens.get(colMint) : undefined;
    const triggerPrice = fromGmxUnitPrice(ord.triggerPrice, idxTok.decimals);
    if (!(triggerPrice > 0) || !Number.isFinite(triggerPrice)) continue;
    out.push({
      venue: "gmx",
      id: pubkey,
      market: ord.marketToken,
      symbol: p.symbol,
      side: ord.side,
      kind: ord.kind,
      sizeUsd: fromGmxUsd(ord.sizeUsd),
      collateralUsd: null,
      collateralToken: colTok?.name.replace(/^W(?=SOL|BTC|ETH)/, "") || null,
      triggerPrice,
      mark: px.get(ord.marketToken)?.index ?? null,
    });
  }
  return out;
}

export async function gmxCancelOrder(wallet: string, orderAddress: string): Promise<{ tx: string; submit: "send" }> {
  const { sdk, s } = await ready();
  const acc = await getMultiple([orderAddress]);
  const ord = acc.data[0] ? readGmxOrder(acc.data[0]) : null;
  if (!ord) throw new Error("This order was already filled or cancelled.");
  if (ord.owner !== wallet) throw new Error("This order belongs to another wallet.");
  const p = s.all.get(ord.marketToken);
  if (!p) throw new Error("This order's market is not listed.");
  const bh = await blockhash();
  const buildCancel = (withTip: boolean) =>
    single(
      withNode(() =>
        sdk.close_orders({
          recent_blockhash: bh,
          payer: wallet,
          compute_unit_price_micro_lamports: PRIORITY_MICRO_LAMPORTS,
          orders: new Map([
            [
              orderAddress,
              {
                owner: ord.owner,
                receiver: ord.receiver,
                rent_receiver: ord.rentReceiver,
                referrer: undefined,
                initial_collateral_token: ord.initialCollateralToken,
                final_output_token: ord.finalOutputToken,
                long_token: ord.longToken ?? p.long,
                short_token: ord.shortToken ?? p.short,
                should_unwrap_native_token: ord.shouldUnwrapNativeToken,
                callback: undefined,
              },
            ],
          ]),
        }),
      ),
      wallet,
      withTip ? [tipIx(wallet)] : [],
    );
  let made = buildCancel(true);
  let bad = await simulate(made.tx);
  if (bad && /Not enough SOL/i.test(bad)) {
    const bare = buildCancel(false);
    if (!(await simulate(bare.tx))) {
      made = bare;
      bad = null;
    }
  }
  if (bad) throw new Error(bad);
  return { tx: made.tx, submit: "send" };
}
