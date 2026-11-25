/**
 * Providing liquidity to a Meteora DLMM pool and withdrawing it: the transactions a wallet signs, built here from
 * our own encoders (features/earn/model/dlmm.ts) with nothing of anyone else's on the path, and what a wallet has in pools.
 *
 * Opening (buildAdd), each step able to refuse with a sentence a person can act on:
 *  1. the pool must be one we list for that token, open, with no transfer hook on either token;
 *  2. the range is chosen around the price the pool has right now (features/earn/model/dlmm.ts planRange);
 *  3. the position's address is a fresh key made in the person's browser: it signs once, to exist, and has no
 *     say over the position afterwards (the wallet owns it);
 *  4. bin arrays the range needs that do not exist yet are created first, and the answer says what that costs;
 *  5. the transaction is checked (features/earn/model/dlmm.ts refuseLp) and simulated on chain before it is returned.
 * Withdrawing (buildRemove) takes everything out of one position, collects its fees and closes it, so the SOL set
 * aside for it returns. A pool's rewards (rare; none is being paid today, but older ones sit unclaimed in positions)
 * are collected in the same transaction, except one whose token runs a transfer hook: the answer says so.
 * We add no fee to either.
 */
import "server-only";
import { PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { Buffer } from "buffer";
import {
  ATA_PROGRAM, BIN_ARRAY_BYTES, LB_PROGRAM, MAX_WIDTH, POSITION_BYTES, TOKEN, TOKEN_2022, WIDTHS, WSOL,
  addInstructions, binArraySeed, binArraysFor, binPrice, ixUnitLimit, ixUnitPrice,
  planRange, positionHolds, readBinArray, readPool, readPosition, refuseLp, refusePool, removeInstructions, shapeHoldings, toleranceBins, unitsFor, unitsOf, withinBitmap,
  type BinState, type LpHolding, type PoolAccounts, type PoolState, type Range, type Width,
} from "@/features/earn/model/dlmm";
import { decimalUnits, type PlainIx } from "@/features/earn/model/combo";
import { tokenLp } from "../../asset/server/lp";
import { toInstruction } from "../../spot/server/swap";
import { rpc } from "../../../lib/server/rpc";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const LB = new PublicKey(LB_PROGRAM);
const EVENT_AUTHORITY = PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], LB)[0].toBase58();
const ata = (owner: string, mint: string, program: string) => PublicKey.findProgramAddressSync([new PublicKey(owner).toBytes(), new PublicKey(program).toBytes(), new PublicKey(mint).toBytes()], new PublicKey(ATA_PROGRAM))[0].toBase58();
const binArrayKey = (pool: string, index: number) => PublicKey.findProgramAddressSync([Buffer.from("bin_array"), new PublicKey(pool).toBytes(), binArraySeed(index)], LB)[0].toBase58();
/** a small price per compute unit so the transaction is not last in line; at most a few hundred-thousandths of a SOL */
const UNIT_PRICE = 100_000;
const TOLERANCE_PCT = 1;

/**
 * Accounts that belong to the pool program, as bytes; anything else (missing, or an account of another program
 * dressed up to look like one of these) reads as null. Chunks of 100.
 */
async function owned(keys: string[]): Promise<(Buffer | null)[]> {
  const out: (Buffer | null)[] = [];
  for (let i = 0; i < keys.length; i += 100) {
    const r = await rpc<{ value: ({ owner: string; data: [string, string] } | null)[] }>("getMultipleAccounts", [keys.slice(i, i + 100), { encoding: "base64", commitment: "confirmed" }], 8000);
    for (const v of r.value) out.push(v && v.owner === LB_PROGRAM ? Buffer.from(v.data[0], "base64") : null);
  }
  return out;
}

/** What the chain asks to be set aside for an account of a size, in SOL; kept an hour. Null if it cannot be read. */
const rents = new Map<number, { sol: number; at: number }>();
async function rentSol(bytes: number): Promise<number | null> {
  const have = rents.get(bytes);
  if (have && Date.now() - have.at < 3_600_000) return have.sol;
  const lamports = await rpc<number>("getMinimumBalanceForRentExemption", [bytes], 5000).catch(() => null);
  if (typeof lamports !== "number" || !(lamports > 0)) return have?.sol ?? null;
  rents.set(bytes, { sol: lamports / 1e9, at: Date.now() });
  return lamports / 1e9;
}

// --- what does not change about a pool: its tokens, their programs and digits ----------------------------------

interface PoolInfo extends PoolAccounts {
  decimalsX: number; decimalsY: number; hook: boolean; binStep: number; at: number;
  /** the pool's rewards with their tokens' programs; `hook` marks one we do not collect (its token runs a program on transfer) */
  rewards: { index: number; mint: string; vault: string; program: string; hook: boolean }[];
}
const INFO_FRESH_MS = 10 * 60_000, INFO_KEEP = 200;
const infos = new Map<string, PoolInfo>();

/* eslint-disable @typescript-eslint/no-explicit-any */
async function poolInfo(pool: string, state: PoolState): Promise<PoolInfo> {
  const have = infos.get(pool);
  if (have && Date.now() - have.at < INFO_FRESH_MS) return have;
  const r = await rpc<{ value: any[] }>("getMultipleAccounts", [[state.mintX, state.mintY, ...state.rewards.map((w) => w.mint)], { encoding: "jsonParsed", commitment: "confirmed" }], 6000);
  const read = (v: any) => {
    const info = v?.data?.parsed?.info, program = v?.owner;
    if (!info || (program !== TOKEN && program !== TOKEN_2022) || !Number.isInteger(info.decimals)) throw new Error("One of this pool's tokens could not be read.");
    const hook = (Array.isArray(info.extensions) ? info.extensions : []).some((e: any) => e?.extension === "transferHook" && e?.state?.programId);
    return { program: program as string, decimals: info.decimals as number, hook };
  };
  const x = read(r.value?.[0]), y = read(r.value?.[1]);
  const info: PoolInfo = {
    pool, mintX: state.mintX, mintY: state.mintY, reserveX: state.reserveX, reserveY: state.reserveY, programX: x.program, programY: y.program,
    eventAuthority: EVENT_AUTHORITY, decimalsX: x.decimals, decimalsY: y.decimals, hook: x.hook || y.hook, binStep: state.binStep, at: Date.now(),
    rewards: state.rewards.map((w, k) => { const t = read(r.value?.[2 + k]); return { ...w, program: t.program, hook: t.hook }; }),
  };
  infos.delete(pool); infos.set(pool, info);
  if (infos.size > INFO_KEEP) for (const k of infos.keys()) { infos.delete(k); if (infos.size <= INFO_KEEP - 40) break; }
  return info;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

async function poolNow(pool: string): Promise<PoolState> {
  const data = await owned([pool]).catch(() => { throw new Error("The pool could not be read right now. Nothing was sent."); });
  const state = data[0] ? readPool(data[0]) : null;
  if (!state) throw new Error("That is not a pool this can provide to.");
  return state;
}

// --- putting a transaction together, checking it, simulating it --------------------------------------------------

interface Checked { tx: string; bytes: number; lamportsOut: number | null }
/**
 * `body` is everything but the compute budget. It is simulated with the most compute a transaction may ask for,
 * and what is returned asks for a quarter more than it used: a fixed guess was too little for a wide range on a
 * new bin array and needlessly much for a narrow one (the priority fee is paid on what is asked for).
 */
async function finish(wallet: string, body: PlainIx[], newPosition: string | null, symbols: [string, string]): Promise<Checked> {
  const [bh, before] = await Promise.all([
    rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 8000),
    rpc<{ value: number }>("getBalance", [wallet, { commitment: "confirmed" }], 6000).catch(() => null),
  ]).catch(() => { throw new Error("The chain is not answering right now. Nothing was sent."); });
  const compile = (units: number) => {
    const ixs = [ixUnitLimit(units), ixUnitPrice(UNIT_PRICE), ...body];
    let bytes: Uint8Array;
    try { bytes = new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(wallet), recentBlockhash: bh.value.blockhash, instructions: ixs.map(toInstruction) }).compileToV0Message()).serialize(); }
    catch { throw new Error("This is too large for one transaction. Try a narrower range."); }
    const refused = refuseLp(wallet, wallet, ixs, newPosition, bytes.length);
    if (refused) throw new Error(refused);
    return bytes;
  };
  const probe = Buffer.from(compile(1_400_000)).toString("base64");
  const sim = await rpc<{ value: { err: unknown; logs: string[] | null; unitsConsumed?: number; accounts: ({ lamports: number } | null)[] | null } }>("simulateTransaction", [probe, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [wallet] } }], 10_000).catch(() => null);
  if (!sim) throw new Error("The transaction could not be checked on chain right now. Nothing was sent.");
  if (sim.value.err) throw new Error(whyFailed(sim.value.err, sim.value.logs || [], symbols));
  const used = sim.value.unitsConsumed;
  const bytes = compile(typeof used === "number" && used > 0 ? unitsFor(used) : 1_400_000);
  const after = sim.value.accounts?.[0]?.lamports;
  return { tx: Buffer.from(bytes).toString("base64"), bytes: bytes.length, lamportsOut: before && typeof after === "number" ? before.value - after : null };
}

/** A failed simulation as a sentence. */
function whyFailed(err: unknown, logs: string[], [sx, sy]: [string, string]): string {
  const all = logs.join("\n"), e = JSON.stringify(err);
  if (/AccountNotFound/.test(e)) return "This wallet has no SOL to pay for the transaction.";
  if (/insufficient lamports|InsufficientFundsForRent|InsufficientFundsForFee/i.test(all + e)) return "Not enough SOL in the wallet for this, the position's deposit and the network fee.";
  if (/insufficient funds/i.test(all)) return "The wallet does not hold that much " + sx + " or " + sy + ".";
  if (/ExceededBinSlippageTolerance|ExceededAmountSlippageTolerance/i.test(all)) return "The price moved while this was being built. Try again.";
  const line = [...logs].reverse().find((l) => /Error Message:/.test(l));
  return line ? "This would fail on chain: " + line.replace(/^.*Error Message:\s*/, "").slice(0, 160) : "This would fail on chain. Nothing was sent.";
}

// --- opening a position ----------------------------------------------------------------------------------------

export interface AddRequest { wallet: string; mint: string; pool: string; position: string; x: string; y: string; width: string }
export interface AddBuilt {
  tx: string; summary: string; position: string;
  symbolX: string; symbolY: string; x: string; y: string;
  /** the price now and the prices the range reaches, in Y per X; how far that is from the price, as parts */
  price: number; low: number; high: number; below: number; above: number; side: Range["side"];
  /** SOL leaving the wallet in all (deposit, set-asides and fee), when the simulation could tell */
  solOut: number | null;
  /** of that: returned when the position is closed; and not returned (new bin arrays). Null when the chain did not say. */
  rentBack: number | null; rentGone: number | null;
}

export async function buildAdd(r: AddRequest): Promise<AddBuilt> {
  if (!ADDRESS.test(r.wallet)) throw new Error("Connect a wallet first.");
  if (!ADDRESS.test(r.mint) || !ADDRESS.test(r.pool) || !ADDRESS.test(r.position)) throw new Error("That request is not complete.");
  if (!(WIDTHS as string[]).includes(r.width)) throw new Error("Choose a range.");
  const book = await tokenLp(r.mint).catch(() => null);
  if (!book) throw new Error("The pool list is not answering right now. Try again in a moment.");
  const listed = book.pools.find((p) => p.id === r.pool);
  if (!listed) throw new Error("That pool is not on the list for this token.");

  const state = await poolNow(r.pool);
  const closed = refusePool(state);
  if (closed) throw new Error(closed);
  const info = await poolInfo(r.pool, state).catch((e) => { throw new Error(/could not be read/.test(String(e.message)) ? e.message : "The pool's tokens could not be read right now. Try again."); });
  if (info.hook) throw new Error("One of this pool's tokens runs its own program on every transfer. Providing to it is not supported here.");
  const symbols: [string, string] = [listed.symbolX, listed.symbolY];

  if (r.x.length > 40 || r.y.length > 40) throw new Error("That is not an amount.");
  const x = r.x.trim() ? unitsOf(r.x, info.decimalsX) : 0n, y = r.y.trim() ? unitsOf(r.y, info.decimalsY) : 0n;
  if (x == null) throw new Error("That is not an amount of " + symbols[0] + " (it has " + info.decimalsX + " decimal places).");
  if (y == null) throw new Error("That is not an amount of " + symbols[1] + " (it has " + info.decimalsY + " decimal places).");
  if (x === 0n && y === 0n) throw new Error("Enter an amount of " + symbols[0] + ", " + symbols[1] + " or both.");
  const range = planRange(state.activeId, state.binStep, x > 0n, y > 0n, r.width as Width);
  if (!range || !withinBitmap(range.lower, range.upper)) throw new Error("This pool's price is outside the range that can be provided to here.");

  const indexes = binArraysFor(range.lower, range.upper), keys = indexes.map((i) => binArrayKey(r.pool, i));
  const [existing, taken] = await Promise.all([owned(keys), rpc<{ value: unknown }>("getAccountInfo", [r.position, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 0 } }], 6000)]).catch(() => { throw new Error("The pool could not be read right now. Nothing was sent."); });
  if (taken.value) throw new Error("That position address is already in use. Try again.");
  const arrays = indexes.map((index, k) => ({ index, key: keys[k], exists: !!existing[k] }));
  const missing = arrays.filter((a) => !a.exists);

  const user = { wallet: r.wallet, userX: ata(r.wallet, info.mintX, info.programX), userY: ata(r.wallet, info.mintY, info.programY) };
  const body = addInstructions(info, user, r.position, range, x, y, state.activeId, toleranceBins(TOLERANCE_PCT, state.binStep, range.lower, range.upper), arrays);
  const [done, positionRent, arrayRent] = await Promise.all([finish(r.wallet, body, r.position, symbols), rentSol(POSITION_BYTES), missing.length ? rentSol(BIN_ARRAY_BYTES) : Promise.resolve(0)]);
  const xText = decimalUnits(x.toString(), info.decimalsX), yText = decimalUnits(y.toString(), info.decimalsY);
  const what = [x > 0n ? xText + " " + symbols[0] : "", y > 0n ? yText + " " + symbols[1] : ""].filter(Boolean).join(" and ");
  return {
    tx: done.tx, position: r.position, symbolX: symbols[0], symbolY: symbols[1], x: xText, y: yText,
    price: binPrice(state.activeId, state.binStep, info.decimalsX, info.decimalsY),
    low: binPrice(range.lower, state.binStep, info.decimalsX, info.decimalsY), high: binPrice(range.upper, state.binStep, info.decimalsX, info.decimalsY),
    below: range.below, above: range.above, side: range.side,
    solOut: done.lamportsOut == null ? null : done.lamportsOut / 1e9, rentBack: positionRent, rentGone: arrayRent == null ? null : missing.length * arrayRent,
    summary: "Provide " + what + " to " + listed.name,
  };
}

// --- withdrawing one -------------------------------------------------------------------------------------------

export interface RemoveRequest { wallet: string; position: string }
export interface RemoveBuilt {
  tx: string; summary: string; symbolX: string; symbolY: string; x: string; y: string;
  /** the pool's rewards are collected in the same transaction; `rewardsLeft` when one of them cannot be collected here */
  rewards: boolean; rewardsLeft: boolean;
}

/** The bin arrays among some accounts' bytes that are this pool's, by index. */
function binsOf(pool: string, accounts: (Buffer | null)[]): Map<number, BinState[]> {
  const bins = new Map<number, BinState[]>();
  for (const d of accounts) { const a = d ? readBinArray(d) : null; if (a && a.pool === pool) bins.set(a.index, a.bins); }
  return bins;
}
/** The bin arrays a position's range touches (its first seventy bins): their addresses in order. */
const arrayKeysOf = (pool: string, lower: number, upper: number) => binArraysFor(lower, Math.min(upper, lower + MAX_WIDTH - 1)).map((i) => binArrayKey(pool, i));

export async function buildRemove(r: RemoveRequest): Promise<RemoveBuilt> {
  if (!ADDRESS.test(r.wallet)) throw new Error("Connect a wallet first.");
  if (!ADDRESS.test(r.position)) throw new Error("That request is not complete.");
  const got = await owned([r.position]).catch(() => { throw new Error("The position could not be read right now. Nothing was sent."); });
  const pos = got[0] ? readPosition(got[0]) : null;
  if (!pos) throw new Error("That position is no longer there. It may already be withdrawn.");
  if (pos.owner !== r.wallet) throw new Error("That position belongs to another wallet.");
  if (pos.upper - pos.lower + 1 > MAX_WIDTH) throw new Error("This position is wider than can be withdrawn here in one transaction. Withdraw it where it was opened.");
  // the pool and the position's bin arrays in one read: what it holds is worked out against the same moment's price
  const keys = arrayKeysOf(pos.pool, pos.lower, pos.upper);
  const [poolBytes, ...arrayBytes] = await owned([pos.pool, ...keys]).catch(() => { throw new Error("The pool could not be read right now. Nothing was sent."); });
  const state = poolBytes ? readPool(poolBytes) : null;
  if (!state) throw new Error("That position's pool could not be read. Nothing was sent.");
  const info = await poolInfo(pos.pool, state).catch(() => { throw new Error("The pool's tokens could not be read right now. Try again."); });
  if (info.hook) throw new Error("One of this pool's tokens runs its own program on every transfer. Withdraw this position where it was opened.");
  const bins = binsOf(pos.pool, arrayBytes);
  const empty = pos.shares.every((s) => s === 0n);
  // a bin array that is not there: only a position that never held anything can sit over one, and it is just closed
  if (bins.size !== keys.length && !empty) throw new Error("The pool could not be read in full right now. Nothing was sent.");
  const holds = positionHolds(pos, bins);

  const user = { wallet: r.wallet, userX: ata(r.wallet, info.mintX, info.programX), userY: ata(r.wallet, info.mintY, info.programY) };
  // whatever the pool pays on top of fees is collected too (a position with rewards unclaimed does not close)
  const rewards = info.rewards.filter((w) => !w.hook).map((w) => ({ index: w.index, mint: w.mint, vault: w.vault, program: w.program, userAccount: ata(r.wallet, w.mint, w.program) }));
  const body = removeInstructions(info, user, r.position, pos, bins.size === keys.length ? keys : [], rewards);
  const names = await symbolsOf(info).catch(() => ["the first token", "the second token"] as [string, string]);
  const done = await finish(r.wallet, body, null, names).catch((e) => {
    // a release point set on the position means its owner locked it; the chain's own message for that is terse
    throw pos.lockRelease > 0n ? new Error("This position has a lock on it and cannot be withdrawn yet. (" + String((e as Error).message).slice(0, 120) + ")") : e;
  });
  const xText = decimalUnits(holds.x.toString(), info.decimalsX), yText = decimalUnits(holds.y.toString(), info.decimalsY);
  return {
    tx: done.tx, symbolX: names[0], symbolY: names[1], x: xText, y: yText, rewards: rewards.length > 0, rewardsLeft: rewards.length < info.rewards.length,
    summary: (holds.x === 0n && holds.y === 0n ? "Close an emptied position, collecting any fees left in it" : "Withdraw " + xText + " " + names[0] + " and " + yText + " " + names[1] + " with their fees") + (rewards.length ? " and the pool's rewards" : ""),
  };
}

/** The two tokens' symbols, from whichever list knows the pool. */
async function symbolsOf(info: PoolInfo): Promise<[string, string]> {
  for (const mint of [info.mintX, info.mintY]) {
    const p = (await tokenLp(mint).catch(() => null))?.pools.find((q) => q.id === info.pool);
    if (p) return [p.symbolX, p.symbolY];
  }
  const short = (m: string) => (m === WSOL ? "SOL" : m.slice(0, 4) + "…");
  return [short(info.mintX), short(info.mintY)];
}

// --- what a wallet has in pools ----------------------------------------------------------------------------------

export interface LpPositionRow {
  id: string; lower: number; upper: number;
  /** the prices its range reaches, in Y per X */
  low: number; high: number;
  inRange: boolean;
  /** what it holds now, as decimal text; null when the pool could not be read in full */
  x: string | null; y: string | null;
  /** too wide to withdraw here in one transaction */
  wide: boolean;
}
export interface WalletLpPool extends LpHolding { price: number | null; rows: LpPositionRow[] }
export interface WalletLp { wallet: string; mint: string | null; pools: WalletLpPool[]; at: number; stale: boolean; /** there are more pools or positions than are read here */ more: boolean }

const PORTFOLIO = "https://dlmm.datapi.meteora.ag/portfolio/open?user=";
const WALLET_FRESH_MS = 20_000, WALLET_KEEP = 300;
const wallets = new Map<string, WalletLp>();

/** One pool's positions read from the chain: their ranges and what they hold. */
async function detail(h: LpHolding, positions: string[]): Promise<{ price: number | null; rows: LpPositionRow[] }> {
  // two reads for a pool however many positions are in it: the pool with the positions, then the bin arrays under them
  const [poolBytes, ...got] = await owned([h.pool, ...positions]);
  const state = poolBytes ? readPool(poolBytes) : null;
  if (!state) throw new Error("not a pool");
  const info = await poolInfo(h.pool, state);
  const read = positions.map((id, k) => ({ id, pos: got[k] ? readPosition(got[k] as Buffer) : null })).filter((p) => p.pos && p.pos.pool === h.pool) as { id: string; pos: NonNullable<ReturnType<typeof readPosition>> }[];
  const need = [...new Set(read.flatMap((p) => arrayKeysOf(h.pool, p.pos.lower, p.pos.upper)))].slice(0, 60);
  const bins = binsOf(h.pool, await owned(need).catch(() => []));
  const price = (id: number) => binPrice(id, state.binStep, info.decimalsX, info.decimalsY);
  return {
    price: price(state.activeId),
    rows: read.map(({ id, pos }) => {
      const holds = positionHolds(pos, bins);
      return {
        id, lower: pos.lower, upper: pos.upper, low: price(pos.lower), high: price(pos.upper), inRange: state.activeId >= pos.lower && state.activeId <= pos.upper,
        x: holds.complete ? decimalUnits(holds.x.toString(), info.decimalsX) : null, y: holds.complete ? decimalUnits(holds.y.toString(), info.decimalsY) : null,
        wide: pos.upper - pos.lower + 1 > MAX_WIDTH,
      };
    }).sort((a, b) => a.lower - b.lower),
  };
}

/**
 * A wallet's positions, in the pools of one token or in all. Which pools it is in comes from Meteora's data
 * service (one request, and a wallet in none costs the chain nothing); the positions themselves are then read
 * from the chain. `also` names positions just opened here that the service may not have noticed yet: they are
 * read from the chain directly and put under their pool.
 */
export async function walletLp(wallet: string, mint: string | null, also: string[] = [], fresh = false): Promise<WalletLp> {
  const cacheKey = wallet + ":" + (mint || "");
  const have = wallets.get(cacheKey);
  if (have && !fresh && !also.length && Date.now() - have.at < WALLET_FRESH_MS) return have;
  let holdings: LpHolding[], more = false;
  try {
    const res = await fetch(PORTFOLIO + wallet, { cache: "no-store", signal: AbortSignal.timeout(6000), headers: { accept: "application/json" } });
    if (!res.ok) throw new Error("positions service answered " + res.status);
    const raw = await res.json();
    holdings = shapeHoldings(raw, mint || undefined);
    more = raw?.hasNext === true;
  } catch (e) {
    if (have) return { ...have, stale: true };
    throw e;
  }
  // positions opened a moment ago: find their pool on chain and add them where the service has not yet
  const known = new Set(holdings.flatMap((h) => h.positions));
  const extra = also.filter((a) => ADDRESS.test(a) && !known.has(a)).slice(0, 4);
  if (extra.length) {
    const got = await owned(extra).catch(() => null);
    for (let k = 0; k < extra.length; k++) {
      const pos = got?.[k] ? readPosition(got[k] as Buffer) : null;
      if (!pos || pos.owner !== wallet) continue;
      let h = holdings.find((q) => q.pool === pos.pool);
      if (!h) {
        const listed = mint ? (await tokenLp(mint).catch(() => null))?.pools.find((p) => p.id === pos.pool) : null;
        if (mint && !listed) continue;
        h = { pool: pos.pool, name: listed?.name || "Pool", mintX: listed?.mintX || "", mintY: listed?.mintY || "", symbolX: listed?.symbolX || "?", symbolY: listed?.symbolY || "?", binStep: listed?.binStep || 0, balanceUsd: 0, feesUsd: 0, positions: [], outOfRange: [] };
        holdings.push(h);
      }
      h.positions.push(extra[k]);
    }
  }
  // three pools at a time: quick for a wallet in many, and no burst at the node
  const pools: WalletLpPool[] = [];
  const list = holdings.slice(0, 8);
  if (holdings.length > 8 || list.some((h) => h.positions.length > 20)) more = true;
  for (let i = 0; i < list.length; i += 3) {
    pools.push(...await Promise.all(list.slice(i, i + 3).map(async (h) => {
      const d = await detail(h, h.positions.slice(0, 20)).catch(() => null);
      return { ...h, price: d?.price ?? null, rows: d?.rows ?? [] };
    })));
  }
  const out: WalletLp = { wallet, mint, pools, at: Date.now(), stale: false, more };
  wallets.delete(cacheKey); wallets.set(cacheKey, out);
  if (wallets.size > WALLET_KEEP) for (const k of wallets.keys()) { wallets.delete(k); if (wallets.size <= WALLET_KEEP - 50) break; }
  return out;
}
