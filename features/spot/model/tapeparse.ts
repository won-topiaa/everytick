/**
 * Reading one trade out of one transaction: the part of the token tape (features/spot/server/tokentape.ts) that needs no
 * server, so it can be run against real transactions in tapeparse.test.ts.
 *
 * Every swap of a mint — pump.fun curve, PumpSwap, Raydium, Meteora, Orca, routed through Jupiter or not —
 * moves token balances. We read the transaction's balances before and after and find the pool side of the
 * trade: an owner whose token balance went one way while its SOL or dollar balance went the other (the curve
 * PDA, the pool state, the AMM authority…). Price = what the pool was paid / the tokens it gave, at the pool, so
 * trader fees, tips, rent and a token's own transfer fee never leak in.
 *
 * Not a trade, and not read as one: adding or removing liquidity (token and quote move the same way at the
 * pool), plain transfers, and a failed transaction.
 */

export const WSOL = "So11111111111111111111111111111111111111112";
/**
 * The dollar tokens a trade can be priced in. One wrong letter here loses every trade paid in that token, with
 * no error anywhere: the tape was written with a mistyped USDC address and for its first days read no USDC trade
 * at all (found 2026-11-11). tapeparse.test.ts prices real USDC swaps so that cannot come back unnoticed.
 */
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
/**
 * USD1 (World Liberty Financial): what tokens launched on Bonk.fun's USD1 side are quoted in. Confirmed on chain
 * (6 decimals, classic token program) and pinned by two real trades in the tests, a buy and a sale.
 */
export const USD1 = "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB";
/**
 * PYUSD (PayPal, Token-2022) and USDS (Sky): both confirmed on chain and pinned by real trades in the tests — a
 * token quoted in PYUSD bought and sold, and a sale split between a USDS pool and a pool we cannot price.
 */
export const PYUSD = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
export const USDS = "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA";
const STABLES = [USDC, USDT, USD1, PYUSD, USDS];
const ATA_RENT = 0.00203928;
/** pools of one split order trade within this factor of each other; further apart is another kind of leg */
const SAME_TRADE = 1.1;
/** a signer's own amount this much over the priced pools' share means part of the order went where we cannot price it */
const WHOLE_ORDER = 1.02;
/**
 * tokens given and tokens taken within this ratio of each other are the two ends of one trade. Wide, because a
 * token's own transfer fee (15% exists) makes the receiving end smaller; what is not a mirror is a crumb left by a
 * route passing through, which is far smaller still.
 */
const MIRROR = 0.5;
/** a trader's SOL leg smaller than this share of its dollar leg is tips and rent */
const COST_SHARE = 0.03;

export interface TapePrint {
  id: string; time: number; price: number; base: number; quote: number; side: "buy" | "sell";
  /** SOL the pool side was paid or paid out; null when the trade was paid in dollars only */
  sol: number | null;
  /** the signer whose tokens moved; for a keeper-sent trade the account that received or gave the token; else the fee payer */
  wallet: string; slot: number;
  /** when our server saw it (ms) — live prints only */
  rx: number | null;
}

/** one token account's balance: `raw` in the mint's smallest unit, exactly as the chain holds it */
export interface TB { mint: string; owner: string; raw: bigint; dec: number }
/**
 * A transaction reduced to what pricing needs, the same from the node's history and from its live stream.
 * `signers`: how many of the first `keys` signed it; the first of them paid the fee.
 */
export interface Norm { sig: string; slot: number; time: number; keys: string[]; signers: number; fee: number; pre: number[]; post: number[]; preTok: TB[]; postTok: TB[]; rx: number | null }

/**
 * How much of each mint every owner gained or lost, in whole tokens; owners whose balance did not change are
 * not in the map.
 *
 * Summed in the chain's integer units and divided once at the end. Summing already-divided amounts leaves a
 * false remainder: an authority that holds many pools and only passes SOL from one to the next came out as
 * having gained 0.0000000002 SOL in six cases of ten, and a "trade" of that size against a real dollar leg
 * prices at billions.
 */
export function deltas(n: Norm): Map<string, number> {
  const sum = new Map<string, { raw: bigint; dec: number }>();
  const put = (t: TB, sign: 1n | -1n) => {
    const k = t.owner + "|" + t.mint;
    const s = sum.get(k);
    if (s) s.raw += sign * t.raw; else sum.set(k, { raw: sign * t.raw, dec: t.dec });
  };
  for (const t of n.preTok) put(t, -1n);
  for (const t of n.postTok) put(t, 1n);
  const d = new Map<string, number>();
  for (const [k, s] of sum) if (s.raw !== 0n) d.set(k, Number(s.raw) / 10 ** s.dec);
  return d;
}

interface Leg { owner: string; dt: number; usd: number; sol: number }

/**
 * `sol` is the dollar price of SOL to value SOL legs with. `mult` is the mint's display multiplier at the time
 * of the trade (features/spot/model/uiscale.ts): balances in a transaction are raw, every price a person sees is per displayed
 * unit. `pools` are pool addresses already known for the mint (its launch curve, its main pool); they only
 * settle which end of a trade is the pool when the balances alone cannot.
 */
export function parsePrint(n: Norm, mint: string, sol: number, mult = 1, pools?: ReadonlySet<string>): TapePrint | null {
  const d = deltas(n);
  const signers = n.keys.slice(0, Math.max(1, n.signers));
  const payer = n.keys[0];
  const tail = "|" + mint;
  // SOL itself: only a dollar leg can price it. Its own SOL legs (wrapping, rent, fees, every swap that pays in
  // SOL) are not a price, and reading them as one drew candles billions of times apart.
  const isSol = mint === WSOL;
  /**
   * What moved against `dt` tokens at `owner`: SOL (wrapped, plus `lamports` of SOL in its own account) and
   * dollar tokens. Usually one of the two; both when one authority holds a SOL pool and a dollar pool of the
   * token and the order was split over them.
   */
  const against = (owner: string, dt: number, lamports: number) => {
    const qs = isSol ? 0 : (d.get(owner + "|" + WSOL) || 0) + lamports;
    let qu = 0;
    for (const s of STABLES) qu += d.get(owner + "|" + s) || 0;
    return {
      sol: Math.abs(qs) > 1e-9 && Math.sign(qs) !== Math.sign(dt) ? Math.abs(qs) : 0,
      usd: Math.abs(qu) > 1e-6 && Math.sign(qu) !== Math.sign(dt) ? Math.abs(qu) : 0,
    };
  };
  const lamportsOf = (i: number) => (i >= 0 && n.pre[i] != null && n.post[i] != null ? (n.post[i] - n.pre[i]) / 1e9 : 0);

  // The pool side. Whoever signed is a trader — a pool is a program's account and cannot sign.
  const legs: Leg[] = [];
  for (const [key, dt] of d) {
    if (!key.endsWith(tail) || Math.abs(dt) < 1e-12) continue;
    const owner = key.slice(0, key.length - tail.length);
    if (signers.includes(owner)) continue;
    const q = against(owner, dt, lamportsOf(n.keys.indexOf(owner)));
    const usd = q.sol * sol + q.usd;
    if (usd > 0) legs.push({ owner, dt, usd, sol: q.sol });
  }
  /** The trade as a signer's own balances tell it: the largest one among the signers, or null when none is clean. */
  const ownTrade = (): Leg | null => {
    let found: Leg | null = null;
    for (let i = 0; i < signers.length; i++) {
      const who = signers[i];
      const dt = d.get(who + tail) || 0;
      if (Math.abs(dt) < 1e-12) continue;
      // It paid, or was paid, in a token we cannot value (a dollar token we do not list, another coin): then the
      // SOL that left it is only fees and tips, and a price made of those is noise. No print.
      if (movedOther(d, who, mint, dt)) continue;
      let lamports = lamportsOf(i);
      if (i === 0) {
        // the fee payer's SOL also paid the fee, and the rent of the token account it opened to receive into
        lamports += n.fee / 1e9;
        const created = !n.preTok.some((t) => t.owner === who && t.mint === mint) && n.postTok.some((t) => t.owner === who && t.mint === mint);
        if (created && dt > 0) lamports += ATA_RENT;
      }
      const q = against(who, dt, lamports);
      // a trader's SOL moves for tips and rent as well: beside a dollar leg many times its size it is cost, not price
      if (q.usd > 0 && q.sol * sol < q.usd * COST_SHARE) q.sol = 0;
      const usd = q.sol * sol + q.usd;
      if (!(usd > 0)) continue;
      if (!found || Math.abs(dt) > Math.abs(found.dt)) found = { owner: who, dt: -dt, usd, sol: q.sol };
    }
    return found;
  };
  let trade: Leg | null = null;
  if (legs.length) {
    // Legs that gave the token and legs that took it. Usually there is one kind only — the pools of the trade.
    const gave = legs.filter((l) => l.dt < 0), took = legs.filter((l) => l.dt > 0);
    const total = (ls: Leg[]) => ls.reduce((s, l) => s + Math.abs(l.dt), 0);
    let side = legs;
    if (gave.length && took.length) {
      const r = total(gave) / total(took);
      if (r > MIRROR && r < 1 / MIRROR) {
        // Both kinds, in about the same amount: the two ends of one trade. The trader was itself a program's
        // account (a bot's vault), so it did not sign and looks like a pool in mirror image — possibly facing
        // several pools at once. Price and size are the same from either end; only buy/sell hangs on which
        // end is the pool. A known pool address settles it. Otherwise the pool is taken to be the end holding
        // more of the token before and after: a vault that buys from nothing or sells everything holds none
        // at one end. That guess is wrong for a vault that sits on more of the token than the pool does.
        const known = (ls: Leg[]) => ls.some((l) => !!pools?.has(l.owner));
        const deepest = (ls: Leg[]) => Math.max(...ls.map((l) => depth(n, l.owner, mint)));
        side = known(gave) !== known(took) ? (known(gave) ? gave : took) : deepest(gave) >= deepest(took) ? gave : took;
      } else side = r > 1 ? gave : took;
    }
    let best = side[0];
    for (const l of side) if (Math.abs(l.dt) > Math.abs(best.dt)) best = l;
    // A router splits one order over several pools. The pools that traded the same way at about the same price
    // are that one order: counted together, or the print would carry only the largest pool's share of it.
    const px = best.usd / Math.abs(best.dt);
    trade = { owner: best.owner, dt: 0, usd: 0, sol: 0 };
    for (const l of side) {
      const r = l.usd / Math.abs(l.dt) / px;
      if (r > SAME_TRADE || r < 1 / SAME_TRADE) continue;
      trade.dt += l.dt; trade.usd += l.usd; trade.sol += l.sol;
    }
    // A route can put part of an order through a pool we can price and the rest through one we cannot (the
    // token swapped for another coin on the way). The pools above then carry only their part. When a signer's own
    // balances say the whole of it — the token one way, only SOL and dollars the other — at the same price, the
    // print is the whole order.
    // Only when the rest really went through such a pool: some other account took (or gave) the token the same
    // way against a token we cannot value. Without that the difference is something else — a transfer fee kept
    // on the way, a second thing the signer did — and the pools' own figures stand.
    const elsewhere = () => {
      for (const [key, dt] of d) {
        if (!key.endsWith(tail) || Math.sign(dt) !== Math.sign(trade!.dt) || Math.abs(dt) < 1e-12) continue;
        const owner = key.slice(0, key.length - tail.length);
        if (!signers.includes(owner) && !legs.some((l) => l.owner === owner) && movedOther(d, owner, mint, dt)) return true;
      }
      return false;
    };
    const own = isSol ? null : ownTrade();
    if (own && Math.sign(own.dt) === Math.sign(trade.dt) && Math.abs(own.dt) > Math.abs(trade.dt) * WHOLE_ORDER && elsewhere()) {
      const r = own.usd / Math.abs(own.dt) / (trade.usd / Math.abs(trade.dt));
      if (r < SAME_TRADE && r > 1 / SAME_TRADE) trade = { owner: trade.owner, dt: own.dt, usd: own.usd, sol: own.sol };
    }
  } else {
    if (isSol) return null;
    // No pool-shaped counterparty in the balances: the pool was paid in some other token (a route through one),
    // or the program is an unusual one. Priced by what a signer itself paid or received — fees included, which
    // is why the pool side is preferred whenever there is one.
    trade = ownTrade();
    if (!trade) return null;
  }
  const t: Leg = trade;
  const base = Math.abs(t.dt) * mult;
  // dust swaps price badly (rent and rounding dominate): they never form candles
  if (!(t.usd > 0.5) || !(base > 0)) return null;
  // Who traded: the first signer whose own token balances changed. When none did — a keeper or relayer sending
  // for an account that does not sign — it is the account on the other end of the pool: the one whose balance of
  // this token moved the trader's way and that exchanged no other token against it (which the next pool of a
  // route would have). Failing that too, the fee payer is all the transaction says.
  let wallet = "";
  for (const who of signers) {
    let moved = false;
    for (const k of d.keys()) if (k.startsWith(who + "|")) { moved = true; break; }
    if (moved) { wallet = who; break; }
  }
  if (!wallet) {
    let most = 0;
    for (const [key, dt] of d) {
      if (!key.endsWith(tail) || Math.sign(dt) === Math.sign(t.dt) || Math.abs(dt) <= most) continue;
      const owner = key.slice(0, key.length - tail.length);
      if (owner === t.owner || movedOther(d, owner, mint, dt)) continue;
      most = Math.abs(dt); wallet = owner;
    }
  }
  if (!wallet) wallet = payer;
  return { id: n.sig, time: n.time, price: t.usd / base, base, quote: t.usd, side: t.dt < 0 ? "buy" : "sell", sol: t.sol > 0 ? t.sol : null, wallet, slot: n.slot, rx: n.rx };
}

/** `owner` moved some token other than `mint`, SOL and the dollar tokens against its `dt` of the mint */
function movedOther(d: Map<string, number>, owner: string, mint: string, dt: number): boolean {
  const head = owner + "|";
  for (const [k, v] of d) {
    if (!k.startsWith(head)) continue;
    const m = k.slice(head.length);
    if (m === mint || m === WSOL || STABLES.includes(m)) continue;
    if (Math.sign(v) !== Math.sign(dt)) return true;
  }
  return false;
}

/** the least of the mint an owner held, before or after: a pool's stays large, a trader's touches zero */
function depth(n: Norm, owner: string, mint: string): number {
  let pre = 0, post = 0;
  for (const t of n.preTok) if (t.owner === owner && t.mint === mint) pre += Number(t.raw);
  for (const t of n.postTok) if (t.owner === owner && t.mint === mint) post += Number(t.raw);
  return Math.min(pre, post);
}

// ---------- from the node ----------

type RawTB = { mint?: string; owner?: string; uiTokenAmount?: { amount?: string; decimals?: number } };
function tbs(list: RawTB[] | undefined | null): TB[] {
  const out: TB[] = [];
  for (const t of list || []) {
    // a balance with no owner or no amount cannot be attributed to anyone: left out rather than guessed
    if (!t?.mint || !t.owner || !/^\d+$/.test(t.uiTokenAmount?.amount || "")) continue;
    out.push({ mint: t.mint, owner: t.owner, raw: BigInt(t.uiTokenAmount!.amount!), dec: Number(t.uiTokenAmount!.decimals) || 0 });
  }
  return out;
}

/**
 * The limit to send with getTransaction. A node refuses any transaction newer than the limit asked for (error
 * -32015) — the history asked with 0 and so never saw a version 1 transaction, six of every seven swaps in the
 * pool this was found on. 255 is the highest the field holds: nothing is refused, on an old node or a new one.
 * What we can actually read is decided here instead, by `readRpc`.
 */
export const ANY_TX_VERSION = 255;

export type TxVersion = "legacy" | 0 | 1;
/**
 * refused  the node gave an error for this one (busy, limited): worth asking again
 * absent   the node does not hold it
 * failed   the transaction itself failed on chain: nothing was traded
 * version  a format newer than this code knows; it is not priced by guesswork
 * shape    an answer without the parts pricing needs
 */
export type RpcRead = { ok: true; n: Norm; version: TxVersion } | { ok: false; why: "refused" | "absent" | "failed" | "version" | "shape" };

/* eslint-disable @typescript-eslint/no-explicit-any */
/** One answer of a getTransaction call (`{ result, error }`, json encoding). */
export function readRpc(item: unknown): RpcRead {
  const a = item as any;
  if (!a || typeof a !== "object" || a.error) return { ok: false, why: "refused" };
  const r = a.result;
  if (r == null) return { ok: false, why: "absent" };
  const meta = r.meta, msg = r.transaction?.message, sig = r.transaction?.signatures?.[0];
  if (!meta || !msg || typeof sig !== "string" || !Array.isArray(msg.accountKeys) || !Array.isArray(meta.preBalances) || !Array.isArray(meta.postBalances)) return { ok: false, why: "shape" };
  if (meta.err) return { ok: false, why: "failed" };
  // without a block time the trade cannot be placed on a chart
  if (!(Number(r.blockTime) > 0)) return { ok: false, why: "shape" };
  // Legacy and version 1 carry every account in the message. Version 0 adds the ones it loaded from address
  // tables, which the node lists in the meta.
  const version: unknown = r.version ?? "legacy";
  if (version !== "legacy" && version !== 0 && version !== 1) return { ok: false, why: "version" };
  const keys: string[] = [...msg.accountKeys.map((k: any) => (typeof k === "string" ? k : k?.pubkey)), ...(meta.loadedAddresses?.writable || []), ...(meta.loadedAddresses?.readonly || [])];
  if (!keys.length || keys.some((k) => typeof k !== "string") || meta.preBalances.length !== keys.length || meta.postBalances.length !== keys.length) return { ok: false, why: "shape" };
  return {
    ok: true, version,
    n: { sig, slot: Number(r.slot) || 0, time: Number(r.blockTime) * 1000, keys, signers: Number(msg.header?.numRequiredSignatures) || 1, fee: Number(meta.fee) || 0, pre: meta.preBalances.map(Number), post: meta.postBalances.map(Number), preTok: tbs(meta.preTokenBalances), postTok: tbs(meta.postTokenBalances), rx: null },
  };
}

/**
 * One transaction update of the node's live stream (Yellowstone). Keys and signature arrive as bytes; a
 * version 1 message has all its accounts in `accountKeys` and nothing loaded, so the same reading serves it.
 */
export function fromGeyser(tx: any, rx: number): Norm | null {
  const info = tx?.transaction;
  const meta = info?.meta;
  if (!meta || meta.err) return null;
  const msg = info.transaction?.message;
  const keys = [...(msg?.accountKeys || []), ...(meta.loadedWritableAddresses || []), ...(meta.loadedReadonlyAddresses || [])].map(b58);
  if (!keys.length) return null;
  return {
    sig: info.signature ? b58(info.signature) : "", slot: Number(tx.slot) || 0, time: rx, keys, signers: Number(msg?.header?.numRequiredSignatures) || 1, fee: Number(meta.fee || 0),
    pre: (meta.preBalances || []).map(Number), post: (meta.postBalances || []).map(Number), preTok: tbs(meta.preTokenBalances), postTok: tbs(meta.postTokenBalances), rx,
  };
}
/** A version 1 transaction on the live stream: only these carry the inline budget block. Used for counting. */
export function geyserIsV1(tx: any): boolean { return tx?.transaction?.transaction?.message?.config != null; }
/* eslint-enable @typescript-eslint/no-explicit-any */

const ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/**
 * base58 of an address (32 bytes) or a signature (64 bytes). Runs for every account of every transaction the
 * live stream delivers, so it works on small integers only (measured: half the time of the wallet library's).
 */
export function b58(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  // base-58 digits, least significant first: 138 of them hold 100 bytes, with one to spare
  const digits = new Uint8Array((((bytes.length - zeros) * 138) / 100 | 0) + 1);
  let len = 0;
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i], j = 0;
    for (; j < len || carry; j++) { carry += digits[j] * 256; digits[j] = carry % 58; carry = (carry / 58) | 0; }
    len = j;
  }
  let s = "";
  for (let k = 0; k < zeros; k++) s += "1";
  for (let k = len - 1; k >= 0; k--) s += ALPHA[digits[k]];
  return s;
}
