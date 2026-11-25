/**
 * Hylo on chain (features/earn/model/hylo.ts): what each token is worth and pays, and the transactions that buy and
 * sell them for USDC through Hylo's router, signed by the wallet alone.
 *
 * Where the numbers come from:
 * - leverage tokens on outside collateral (xBTC, xHYPE, ...): the router's registry lists them; each pair's account
 *   gives the hyUSD its collateral backs and its last borrow-rate harvest, the vault its collateral, and the Pyth
 *   account the pair names the collateral's price (the price Hylo itself uses). Value = collateral − hyUSD; price = that over the token's supply.
 * - xSOL and the earn pool: Hylo's own stats endpoint (api.hylo.so/stats, what hylo.so shows), which reads the
 *   exchange's staked-SOL state that would otherwise need its whole account layout here.
 *
 * A buy is two router calls in one transaction: USDC → hyUSD, then hyUSD → the token. The second call's amount must
 * be known when the wallet signs, so the first is simulated for the hyUSD it pays and the second spends that, a
 * hair under (the oracle can move before it lands): what is left stays as hyUSD in the wallet, which the board
 * lists and sells back for USDC. Every call carries Hylo's own slippage check against the simulated amount.
 */
import "server-only";
import { AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { getMultiple, rpc } from "../../../../lib/server/rpc";
import { lookupTables, quote, swapPieces, toInstruction } from "../../../spot/server/swap";
import { refuseLend, refuseLendTx, baseUnits, type HyloToken, type LendBuilt, type LendRequest } from "@/features/earn/model/lend";
import {
  accountsOf, ata, decodeExoPair, decodeRegistry, earnApy, EHYUSD_MINT, EXO_REGISTRY, exoPairOf, exoVaultAuthOf, HYLO_DECIMALS, HYLO_LOOKUP_TABLE, HYLO_ROUTER,
  HYUSD_MINT, leverCost, leverOf, mintSupply, pythPrice, routeAccounts, routeData, tokenAmount, SOL_USD_FEED, USDC_MINT, USDC_USD_FEED, XSOL_MINT, type Meta,
} from "@/features/earn/model/hylo";

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
/** the outside collateral each leverage token sits on, by mint; one not listed shows by its mint's first letters */
const UNDERLYING: Record<string, string> = {
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: "BTC", "98sMhvDwXj1RQi5c5Mndm3vPe9cBqPrbLaufMXFNMh5g": "HYPE", A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS: "ZEC",
  "5Y8NV33Vv7WbnLfq3zBcKSdYPrk7g2KoiQoe7M2tcxp5": "ONyc", "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": "ETH", "59obFNBzyTBGowrkif5uK7ojS58vsuWz3ZCvg6tfZAGw": "PST",
};
type Stats = {
  exchangeStats?: { totalValueLocked?: number; stablecoinNav?: number; levercoinNav?: number; levercoinSupply?: number; collateralRatio?: number; yieldHarvestCache?: { epoch?: string; stablecoinYieldToPool?: number } };
  stabilityPoolStats?: { lpTokenNav?: number; lpTokenSupply?: number; stabilityPoolCap?: number; stablecoinInPool?: number };
};

let cache: { at: number; rows: HyloToken[] } | null = null, loading: Promise<HyloToken[]> | null = null;
/** Hylo's tokens, read at most once a minute. A pair that cannot be read is left out, not shown wrong. */
export async function hyloBook(): Promise<HyloToken[]> {
  if (cache && Date.now() - cache.at < 60_000) return cache.rows;
  if (loading) return cache?.rows || loading;
  loading = readBook().then((rows) => { if (rows.length) cache = { at: Date.now(), rows }; return rows; }).finally(() => { loading = null; });
  return cache?.rows || loading;
}

async function readBook(): Promise<HyloToken[]> {
  const [reg, stats] = await Promise.all([
    getMultiple([EXO_REGISTRY]).then((r) => (r.data[0] ? decodeRegistry(r.data[0]) : [])),
    fetch("https://api.hylo.so/stats", { cache: "no-store", signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null) as Promise<Stats | null>,
  ]);
  // three reads for every pair at once: the pair accounts, then their oracles and token mints, then the vaults
  const pairs = await getMultiple(reg.map((p) => exoPairOf(p.collateral))).then((r) => r.data.map((b) => (b ? decodeExoPair(b) : null)));
  const owned = await rpc<{ value: ({ owner: string } | null)[] }>("getMultipleAccounts", [reg.map((p) => p.collateral), { encoding: "base64", dataSlice: { offset: 0, length: 0 } }], 6000).catch(() => null);
  const second = await getMultiple([...pairs.map((p) => p?.oracle || EXO_REGISTRY), ...reg.map((p) => p.lever), ...reg.map((p) => p.collateral)]);
  const n = reg.length;
  const vaultKeys = reg.map((p, i) => ata(exoVaultAuthOf(p.collateral), p.collateral, owned?.value[i]?.owner || undefined));
  const vaultData = await getMultiple(vaultKeys).then((r) => r.data);
  const px = reg.map((_, i) => pythPrice(second.data[i] || Buffer.alloc(0))?.price || 0);
  const supplies = reg.map((_, i) => { const m = mintSupply(second.data[n + i]); return m ? Number(m.supply) / 10 ** m.decimals : 0; });
  const vaults = reg.map((_, i) => { const m = mintSupply(second.data[2 * n + i]); return m ? Number(tokenAmount(vaultData[i])) / 10 ** m.decimals : 0; });
  const rows: HyloToken[] = [];
  const ex = stats?.exchangeStats, sp = stats?.stabilityPoolStats;
  const streams: { epoch: number; toPool: number }[] = [];
  if (ex?.yieldHarvestCache) streams.push({ epoch: num(ex.yieldHarvestCache.epoch), toPool: num(ex.yieldHarvestCache.stablecoinYieldToPool) });
  // xSOL: the staked-SOL pool's value over what xSOL is worth in all is its leverage
  const xsolCap = num(ex?.levercoinNav) * num(ex?.levercoinSupply);
  if (ex && xsolCap > 0) {
    rows.push({ kind: "hylo", id: XSOL_MINT, role: "lever", symbol: "xSOL", name: "Leveraged SOL", underlying: "SOL", mint: XSOL_MINT, decimals: HYLO_DECIMALS, price: num(ex.levercoinNav),
      leverage: num(ex.totalValueLocked) > xsolCap ? num(ex.totalValueLocked) / xsolCap : null, apy: null, cost: 0, tvlUsd: xsolCap, capUsd: 0, paused: false });
  }
  reg.forEach((p, i) => {
    const pair = pairs[i];
    if (!pair) return;
    streams.push({ epoch: pair.harvestEpoch, toPool: pair.toPool });
    const price = px[i];
    if (!price) return;
    const l = leverOf(vaults[i] * price, pair.stable, supplies[i]);
    if (!l) return;
    const under = UNDERLYING[p.collateral] || p.collateral.slice(0, 4);
    const value = l.nav * supplies[i];
    rows.push({ kind: "hylo", id: p.lever, role: "lever", symbol: "x" + under.toUpperCase(), name: "Leveraged " + under, underlying: under, mint: p.lever, decimals: HYLO_DECIMALS, price: l.nav,
      leverage: l.leverage, apy: null, cost: leverCost(pair.toPool, pair.borrowFee, value), tvlUsd: value, capUsd: pair.capLimit, paused: pair.paused });
  });
  rows.sort((a, b) => b.tvlUsd - a.tvlUsd);
  const pool = num(sp?.stablecoinInPool);
  if (sp && num(sp.lpTokenNav) > 0) {
    rows.unshift({ kind: "hylo", id: EHYUSD_MINT, role: "earn", symbol: "eHYUSD", name: "Earn pool", underlying: "USD", mint: EHYUSD_MINT, decimals: HYLO_DECIMALS, price: num(sp.lpTokenNav) * (num(ex?.stablecoinNav) || 1),
      leverage: null, apy: streams.length ? earnApy(pool, streams) : null, cost: null, tvlUsd: pool, capUsd: num(sp.stabilityPoolCap), paused: false });
  }
  rows.push({ kind: "hylo", id: HYUSD_MINT, role: "dollar", symbol: "hyUSD", name: "Dollar", underlying: "USD", mint: HYUSD_MINT, decimals: HYLO_DECIMALS, price: num(ex?.stablecoinNav) || 1,
    leverage: null, apy: null, cost: null, tvlUsd: 0, capUsd: 0, paused: false });
  return rows;
}

// ---- transactions ----
const ROUTER = new PublicKey(HYLO_ROUTER);
const pk = (s: string) => new PublicKey(s);
const toIx = (inner: Meta[], data: Buffer) => new TransactionInstruction({ programId: ROUTER, keys: routeAccounts(inner).map((m) => ({ pubkey: pk(m.pubkey), isSigner: m.isSigner, isWritable: m.isWritable })), data });
/** an associated token account made only if it is missing (the ATA program's idempotent create) */
function ensureAta(wallet: string, mint: string, TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"): TransactionInstruction {
  return new TransactionInstruction({ programId: pk("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"), data: Buffer.from([1]), keys: [
    { pubkey: pk(wallet), isSigner: true, isWritable: true }, { pubkey: pk(ata(wallet, mint, TOKEN)), isSigner: false, isWritable: true }, { pubkey: pk(wallet), isSigner: false, isWritable: false },
    { pubkey: pk(mint), isSigner: false, isWritable: false }, { pubkey: pk("11111111111111111111111111111111"), isSigner: false, isWritable: false }, { pubkey: pk(TOKEN), isSigner: false, isWritable: false },
  ] });
}

/**
 * The staked SOL Hylo takes for xSOL, with each stake pool's state account (hylo-idl tokens.rs): hyloSOL for Hylo's
 * own swaps, JitoSOL (the deepest on the open market) when it is bought on Jupiter first.
 */
const HYLOSOL = { mint: "hy1oXYgrBW6PVcJ4s6s2FKavRdwgWTXdfE69AxT7kPT", pool: "hy1oDeVCVRDGkxS26qLVDvRhDpZGfWJ6w9AMvwMegwL" };
const JITOSOL = { mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", pool: "Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb" };
const LSTS = [HYLOSOL, JITOSOL];
/** A leverage token's other side: hyUSD, or the collateral itself (its mint, token program, decimals and oracle). */
type Pair = { collateral: string; program: string; decimals: number; oracle: string } | null;
/** One hop through the router: which inner instruction, and its accounts, for a pair of mints. */
function hop(wallet: string, from: string, to: string, pair: Pair): Meta[] {
  const user = { user: wallet };
  const hy = { user_stablecoin_ta: ata(wallet, HYUSD_MINT) };
  const usdc = { user_usdc_ta: ata(wallet, USDC_MINT), usdc_usd_pyth_feed: USDC_USD_FEED };
  if (from === USDC_MINT && to === HYUSD_MINT) return accountsOf("exchange", "mint_stablecoin_usdc", { ...user, ...hy, ...usdc });
  if (from === HYUSD_MINT && to === USDC_MINT) return accountsOf("exchange", "redeem_stablecoin_usdc", { ...user, ...hy, ...usdc });
  if (from === HYUSD_MINT && to === EHYUSD_MINT) return accountsOf("earn_pool", "user_deposit", { ...user, ...hy, user_lp_token_ta: ata(wallet, EHYUSD_MINT) });
  if (from === EHYUSD_MINT && to === HYUSD_MINT) return accountsOf("earn_pool", "user_withdraw", { ...user, ...hy, user_lp_token_ta: ata(wallet, EHYUSD_MINT) });
  const xsol = { user_levercoin_ta: ata(wallet, XSOL_MINT), sol_usd_pyth_feed: SOL_USD_FEED };
  if (from === HYUSD_MINT && to === XSOL_MINT) return accountsOf("exchange", "convert_stable_to_lever_lst", { ...user, ...hy, ...xsol });
  if (from === XSOL_MINT && to === HYUSD_MINT) return accountsOf("exchange", "convert_lever_to_stable_lst", { ...user, ...hy, ...xsol });
  const l = LSTS.find((x) => x.mint === from || x.mint === to);
  if (l) {
    const lst = { lst_mint: l.mint, user_lst_ta: ata(wallet, l.mint) };
    if (from === USDC_MINT) return accountsOf("exchange", "swap_usdc_to_lst", { ...user, ...usdc, ...lst, pool_state: l.pool, sol_usd_pyth_feed: SOL_USD_FEED });
    if (to === USDC_MINT) return accountsOf("exchange", "swap_lst_to_usdc", { ...user, ...usdc, ...lst, pool_state: l.pool, sol_usd_pyth_feed: SOL_USD_FEED });
    if (to === XSOL_MINT) return accountsOf("exchange", "mint_levercoin_lst", { ...user, ...xsol, ...lst });
    if (from === XSOL_MINT) return accountsOf("exchange", "redeem_levercoin_lst", { ...user, ...xsol, ...lst });
  }
  if (!pair) throw new Error("Hylo does not trade that pair.");
  const ex = { collateral_mint: pair.collateral, collateral_usd_pyth_feed: pair.oracle, user_collateral_ta: ata(wallet, pair.collateral, pair.program) };
  if (from === HYUSD_MINT) return accountsOf("exchange", "convert_stable_to_lever_exo", { ...user, ...hy, ...ex, user_levercoin_ta: ata(wallet, to) });
  if (to === HYUSD_MINT) return accountsOf("exchange", "convert_lever_to_stable_exo", { ...user, ...hy, ...ex, user_levercoin_ta: ata(wallet, from) });
  if (from === USDC_MINT && to === pair.collateral) return accountsOf("exchange", "swap_usdc_to_exo", { ...user, ...usdc, ...ex });
  if (from === pair.collateral && to === USDC_MINT) return accountsOf("exchange", "swap_exo_to_usdc", { ...user, ...usdc, ...ex });
  if (from === pair.collateral) return accountsOf("exchange", "mint_levercoin_exo", { ...user, ...ex, user_levercoin_ta: ata(wallet, to) });
  if (to === pair.collateral) return accountsOf("exchange", "redeem_levercoin_exo", { ...user, ...ex, user_levercoin_ta: ata(wallet, from) });
  throw new Error("Hylo does not trade that pair.");
}

let lut: { at: number; table: AddressLookupTableAccount } | null = null;
async function lookupTable(): Promise<AddressLookupTableAccount[]> {
  if (lut && Date.now() - lut.at < 600_000) return [lut.table];
  const r = await getMultiple([HYLO_LOOKUP_TABLE]).catch(() => null);
  if (!r?.data[0]) return [];
  lut = { at: Date.now(), table: new AddressLookupTableAccount({ key: pk(HYLO_LOOKUP_TABLE), state: AddressLookupTableAccount.deserialize(r.data[0]) }) };
  return [lut.table];
}
const amountAt = (b64: string | undefined) => (b64 ? tokenAmount(Buffer.from(b64, "base64")) : 0n);
type Sim = { value: { err: unknown; logs: string[] | null; unitsConsumed?: number; accounts?: ({ data: [string, string] } | null)[] | null } };

async function compile(wallet: string, ixs: TransactionInstruction[], units = 600_000, extra: AddressLookupTableAccount[] = []): Promise<string> {
  const [own, bh] = await Promise.all([lookupTable(), rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 6000)]);
  const alts = [...own, ...extra];
  const msg = new TransactionMessage({ payerKey: pk(wallet), recentBlockhash: bh.value.blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), ...ixs] }).compileToV0Message(alts);
  const bytes = new VersionedTransaction(msg).serialize();
  if (bytes.length > 1232) throw new Error("This route does not fit in one transaction. Try a smaller amount.");
  return Buffer.from(bytes).toString("base64");
}
/** Simulates and reads the balances of `watch` after it; a failure comes back in words. */
async function simulate(tx: string, watch: string[]): Promise<{ after: bigint[]; units: number }> {
  const sim = await rpc<Sim>("simulateTransaction", [tx, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: watch } }], 8000);
  if (sim.value.err) {
    const logs = sim.value.logs || [];
    if (JSON.stringify(sim.value.err).includes("AccountNotFound")) throw new Error("This wallet has no SOL for the network fee.");
    if (/insufficient (lamports|funds)/i.test(logs.join("\n"))) throw new Error("Not enough in the wallet for this and its network fee.");
    const line = [...logs].reverse().find((l) => /Error Message:/.test(l));
    const why = line ? line.replace(/^.*Error Message:\s*/, "").replace(/\.+$/, "") : "";
    // Hylo takes a price no older than ten seconds; a feed between two updates passes a moment later
    if (/Oracle did not yield a price/i.test(why)) throw new Error("A price feed this needs is a few seconds old right now. Try again in a moment.");
    throw new Error(why ? "Hylo refused: " + why + "." : "This would fail on chain.");
  }
  return { after: (sim.value.accounts || []).map((a) => amountAt(a?.data?.[0])), units: sim.value.unitsConsumed || 0 };
}
async function balances(keys: string[]): Promise<bigint[]> {
  const r = await getMultiple(keys);
  return r.data.map(tokenAmount);
}

/** what part of a Hylo hop's output the next spends: a little under, as the oracle can move before it lands */
const KEEP_BPS = { usd: 5n, crypto: 30n };
/**
 * Market makers' pools that price off a feed their keeper refreshes every slot (Jupiter's labels). A simulation reads
 * state a slot or two behind the tip, where their feed has already lapsed, so a transaction that also mints on Hylo
 * could not be checked before the wallet sees it. These collateral swaps route around them; any other pool that
 * refuses for the same reason is routed around on the next try.
 */
const PROP_AMMS = ["HumidiFi", "SolFi", "SolFi V2", "TesseraV", "ZeroFi", "GoonFi V2", "BisonFi", "AlphaQ", "Obric V2"];
type Leg = { mint: string; decimals: number; program: string };
/** one hop: through Hylo's router, or a swap on Jupiter's (for collateral Hylo does not sell for USDC right now) */
type Step = { via: "hylo" | "jup"; from: Leg; to: Leg };
/**
 * Buy (deposit) with `amount` USDC, or sell (withdraw) `amount` of the token for USDC; for the earn pool both are in
 * dollars, a withdrawal asked for as the eHYUSD worth that today.
 *
 * A leverage token has three ways in and out, tried in this order:
 *  1. through hyUSD: USDC ↔ hyUSD ↔ token, all at Hylo's price;
 *  2. through its collateral, with Hylo's own swap: USDC ↔ collateral ↔ token (Hylo opens this when rebalancing);
 *  3. through its collateral, bought or sold on Jupiter: the token is still minted and redeemed at Hylo's price.
 * Hylo turns a way off when its collateral ratio calls for it ("disabled due to rebalance mode", "rebalancing is
 * inactive"): the first way that simulates cleanly is the one built; any other refusal is the answer.
 */
export async function hyloBuild(r: LendRequest): Promise<LendBuilt> {
  const bad = refuseLend(r);
  if (bad) throw new Error(bad);
  const row = (await hyloBook()).find((x) => x.id === r.id);
  if (!row) throw new Error("That Hylo token is not on the list.");
  if (row.paused) throw new Error("Hylo has paused " + row.symbol + " for now.");
  const exo = row.role === "lever" && row.mint !== XSOL_MINT;
  const pair = exo ? await pairOf(row.mint) : null;
  if (exo && !pair) throw new Error("Hylo's pair for " + row.symbol + " could not be read.");
  const buying = r.action === "deposit";
  const leg = (mint: string, decimals = 6): Leg => ({ mint, decimals, program: TOKEN_PROGRAM });
  const usdc = leg(USDC_MINT), hy = leg(HYUSD_MINT), me = leg(row.mint, HYLO_DECIMALS);
  const two = (via: Step["via"], a: Leg, b: Leg, via2: Step["via"], c: Leg): Step[] => [{ via, from: a, to: b }, { via: via2, from: b, to: c }];
  const ways: Step[][] = [];
  if (row.role === "dollar") ways.push([{ via: "hylo", from: buying ? usdc : hy, to: buying ? hy : usdc }]);
  else if (row.role === "earn") ways.push(buying ? two("hylo", usdc, hy, "hylo", me) : two("hylo", me, hy, "hylo", usdc));
  else {
    const own = pair ? { mint: pair.collateral, decimals: pair.decimals, program: pair.program } : leg(HYLOSOL.mint, 9);
    const market = pair ? own : leg(JITOSOL.mint, 9);
    ways.push(buying ? two("hylo", usdc, hy, "hylo", me) : two("hylo", me, hy, "hylo", usdc));
    ways.push(buying ? two("hylo", usdc, own, "hylo", me) : two("hylo", me, own, "hylo", usdc));
    ways.push(buying ? two("jup", usdc, market, "hylo", me) : two("hylo", me, market, "jup", usdc));
  }
  const inUnits = BigInt(baseUnits(buying || row.role !== "earn" ? r.amount : r.amount / row.price, 6));
  if (inUnits === 0n) throw new Error("That amount is too small.");
  const first = ways[0][0].from;
  const have = (await balances([ata(r.wallet, first.mint)]))[0];
  if (have < inUnits) throw new Error("The wallet has " + (Number(have) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 }) + " " + (first.mint === USDC_MINT ? "USDC" : row.symbol) + ".");
  let last: Error = new Error("This would fail on chain.");
  for (const way of ways) {
    try { return await buildWay(r.wallet, way, inUnits, pair, row, buying, r.amount); }
    catch (e) {
      last = e as Error;
      // a market maker's pool that prices off its own feed can refuse a simulation; route around the ones used once
      const avoid: string[] = [];
      for (let tries = 0; tries < 2; tries++) {
        const used = (last as Error & { venues?: string[] }).venues || [];
        if (!used.length || !/price feed|oracle|stale/i.test(last.message)) break;
        avoid.push(...used);
        try { return await buildWay(r.wallet, way, inUnits, pair, row, buying, r.amount, [...new Set(avoid)]); } catch (e2) { last = e2 as Error; }
      }
      if (!/disabled|rebalanc/i.test(String(last.message))) break;
    }
  }
  throw last;
}
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

async function buildWay(w: string, steps: Step[], inUnits: bigint, pair: Pair, row: HyloToken, buying: boolean, amount: number, avoid: string[] = []): Promise<LendBuilt> {
  const venues: string[] = [];
  try { return await buildSteps(w, steps, inUnits, pair, row, buying, amount, avoid, venues); }
  catch (e) { throw Object.assign(e as Error, { venues }); }
}
async function buildSteps(w: string, steps: Step[], inUnits: bigint, pair: Pair, row: HyloToken, buying: boolean, amount: number, avoid: string[], venues: string[]): Promise<LendBuilt> {
  const legs = [steps[0].from, ...steps.map((s) => s.to)];
  const atas = legs.map((l) => ata(w, l.mint, l.program));
  const before = await balances(atas);
  const ixs: TransactionInstruction[] = [];
  let tables: AddressLookupTableAccount[] = [];
  let amt = inUnits, paid = 0n;
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i], lastStep = i === steps.length - 1;
    if (s.via === "jup") {
      // the least the swap delivers is what the next hop spends; anything above it stays in the wallet
      const q = await quote(s.from.mint, s.to.mint, amt.toString(), 50, 20, { excludeDexes: [...PROP_AMMS, ...avoid] });
      venues.push(...q.routePlan.map((x) => x.swapInfo.label));
      const pieces = await swapPieces(q, w);
      ixs.push(...pieces.body.map(toInstruction));
      tables = [...tables, ...(await lookupTables(pieces.tables))];
      paid = BigInt(q.outAmount);
      amt = BigInt(q.otherAmountThreshold);
      continue;
    }
    ixs.push(ensureAta(w, s.to.mint, s.to.program));
    const metas = hop(w, s.from.mint, s.to.mint, pair);
    const sim = await simulate(await compile(w, [...ixs, toIx(metas, routeData(s.from.mint, s.to.mint, amt))], 1_000_000, tables), [atas[i + 1]]);
    const got = sim.after[0] - before[i + 1];
    if (got <= 0n) throw new Error("Hylo would pay nothing for that.");
    ixs.push(toIx(metas, routeData(s.from.mint, s.to.mint, amt, { expected: got, decimals: s.to.decimals, bps: 50 })));
    paid = got;
    if (!lastStep) amt = (got * (10_000n - (s.from.mint === USDC_MINT && s.to.mint === HYUSD_MINT ? KEEP_BPS.usd : KEEP_BPS.crypto))) / 10_000n;
  }
  const tx = await compile(w, ixs, 1_000_000, tables);
  const check = VersionedTransaction.deserialize(Buffer.from(tx, "base64"));
  const keys = check.message.staticAccountKeys.map((k) => k.toBase58());
  const jupProgram = steps.some((s) => s.via === "jup") ? ["JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"] : [];
  const refused = refuseLendTx(w, keys[0] || "", check.message.header.numRequiredSignatures, check.message.compiledInstructions.map((i) => keys[i.programIdIndex] || "?"), [HYLO_ROUTER, ...jupProgram]);
  if (refused) throw new Error(refused);
  const final = await simulate(tx, []);
  const end = legs[legs.length - 1];
  const out = Number(paid) / 10 ** end.decimals, outSym = end.mint === USDC_MINT ? "USDC" : end.mint === HYUSD_MINT ? "hyUSD" : row.symbol;
  const mid = legs.length === 3 ? legs[1].mint : "";
  const via = !mid ? "" : mid === HYUSD_MINT ? " through hyUSD" : " through " + (mid === JITOSOL.mint ? "JitoSOL" : mid === HYLOSOL.mint ? "hyloSOL" : row.underlying) + (steps.some((x) => x.via === "jup") ? " bought on Jupiter" : "");
  const verb = row.role === "earn" ? (buying ? "Deposit of " : "Withdrawal of ") : buying ? "Buy with " : "Sell ";
  const label = buying || row.role === "earn" ? "USDC" : row.symbol;
  return { tx: await compile(w, ixs, Math.min(1_400_000, Math.ceil((final.units || 700_000) * 1.25)), tables), summary: verb + amount.toLocaleString("en-US", { maximumFractionDigits: 6 }) + " " + label + " → about " + out.toLocaleString("en-US", { maximumFractionDigits: out < 10 ? 4 : 2 }) + " " + outSym + " on Hylo" + via };
}
/** a leverage token's collateral side: its pair account (oracle), the collateral mint's token program and decimals */
async function pairOf(lever: string): Promise<Pair> {
  const collateral = await collateralOf(lever);
  if (!collateral) return null;
  const [pa, mint] = await Promise.all([
    getMultiple([exoPairOf(collateral)]).then((x) => (x.data[0] ? decodeExoPair(x.data[0]) : null)),
    rpc<{ value: { owner: string; data: [string, string] } | null }>("getAccountInfo", [collateral, { encoding: "base64" }], 6000).catch(() => null),
  ]);
  if (!pa || !mint?.value) return null;
  return { collateral, oracle: pa.oracle, program: mint.value.owner, decimals: Buffer.from(mint.value.data[0], "base64")[44] ?? 6 };
}
async function collateralOf(lever: string): Promise<string | null> {
  const r = await getMultiple([EXO_REGISTRY]);
  return (r.data[0] ? decodeRegistry(r.data[0]) : []).find((p) => p.lever === lever)?.collateral || null;
}
