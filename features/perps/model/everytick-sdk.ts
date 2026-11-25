// Copied from hlbase/sdk/ts/everytick.ts (branch hl-perf), with an explicit Buffer import so it runs in the browser.
import { Buffer } from "buffer";
// Prices are market price units, sizes are lots, collateral is token base units. Builders return TransactionInstructions.
import { PublicKey, TransactionInstruction, AccountMeta } from "@solana/web3.js";

export const ED25519_PROGRAM = new PublicKey("Ed25519SigVerify111111111111111111111111111");
export const INSTRUCTIONS_SYSVAR = new PublicKey("Sysvar1nstructions1111111111111111111111111");

export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const IX = { UPDATE_ORACLE: 4, INIT_USER: 12, DEPOSIT: 13, WITHDRAW: 14, LIQUIDATE_BOOK: 34, VAULT_DEPOSIT: 53, VAULT_WITHDRAW: 54,
  SLAB_INIT: 60, SLAB_QUOTE: 63, SLAB_FUND: 64, SLAB_SETTLE: 65, TAKE_FAST: 66, SLAB_KILL: 67, LIQUIDATE_FAST: 70, ASSERT: 71, TAKE_FAST_BATCH: 72, SLAB_GROW: 73, FAST_SIGNER: 74, FAST_PX: 75 } as const;
export const ERRORS: Record<number, string> = { 1: "BadAccount", 2: "BadData", 3: "Margin", 4: "Stale", 5: "NotLiquidatable", 12: "Cap",
  13: "Ledger", 15: "Paused", 17: "Vault", 19: "MissingShards", 23: "UseAdl", 25: "NoFill", 26: "Locked", 27: "Halted", 28: "Assert" };
export const SIZES = { MARKET: 832, USER: 2048, SLAB: 36960, FAST: 2192 } as const;
const SLAB_QUOTES = 2048, PEG_BIAS = 2 ** 31, FAST_PX_MAX_SLOTS = 8;
export const SIDE_BID = 0, SIDE_ASK = 1;

const w = (k: PublicKey): AccountMeta => ({ pubkey: k, isSigner: false, isWritable: true });
const r = (k: PublicKey): AccountMeta => ({ pubkey: k, isSigner: false, isWritable: false });
const s = (k: PublicKey, writable = false): AccountMeta => ({ pubkey: k, isSigner: true, isWritable: writable });
const u64 = (v: bigint | number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const i64 = (v: bigint | number) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return b; };
const ix = (pid: PublicKey, data: Buffer, keys: AccountMeta[]) => new TransactionInstruction({ programId: pid, keys, data });

export function vaultPda(pid: PublicKey, seed: PublicKey): PublicKey { return PublicKey.findProgramAddressSync([Buffer.from("vault"), seed.toBuffer()], pid)[0]; }
/** Slot of one quote in a maker's slab: market idx << 4 | side << 3 | level (side 0 bid, 1 ask; level 0..7). */
export function quoteIndex(marketIdx: number, side: number, level: number): number { return (marketIdx << 4) | (side << 3) | level; }

export const initUser = (pid: PublicKey, authority: PublicKey, user: PublicKey) => ix(pid, Buffer.from([IX.INIT_USER]), [s(authority), w(user)]);
export const deposit = (pid: PublicKey, authority: PublicKey, user: PublicKey, market: PublicKey, tokenVault: PublicKey, src: PublicKey, amount: bigint | number) =>
  ix(pid, Buffer.concat([Buffer.from([IX.DEPOSIT]), u64(amount)]), [s(authority), w(user), r(market), w(tokenVault), w(src), r(TOKEN_PROGRAM)]);
/** extra: shards holding the user's closed orders and every other market the user has a position in. */
export const withdraw = (pid: PublicKey, authority: PublicKey, user: PublicKey, market: PublicKey, tokenVault: PublicKey, dst: PublicKey,
  vaultAuthority: PublicKey, amount: bigint | number, extra: PublicKey[] = []) =>
  ix(pid, Buffer.concat([Buffer.from([IX.WITHDRAW]), u64(amount)]), [s(authority), w(user), r(market), w(tokenVault), w(dst), r(TOKEN_PROGRAM), r(vaultAuthority), ...extra.map(w)]);

export const slabInit = (pid: PublicKey, authority: PublicKey, user: PublicKey, slab: PublicKey) => ix(pid, Buffer.from([IX.SLAB_INIT]), [s(authority), r(user), w(slab)]);
/** items: [quoteIndex, px, qty]; qty 0 pulls a level. About 95 items fit in one transaction. */
export function slabQuote(pid: PublicKey, authority: PublicKey, slab: PublicKey, items: [number, number, number][]) {
  const b = Buffer.alloc(1 + items.length * 10); b[0] = IX.SLAB_QUOTE;
  items.forEach(([i, p, q], k) => { b.writeUInt16LE(i, 1 + k * 10); b.writeUInt32LE(p, 3 + k * 10); b.writeUInt32LE(q, 7 + k * 10); });
  return ix(pid, b, [s(authority), w(slab)]);
}
export const slabKill = (pid: PublicKey, authority: PublicKey, slab: PublicKey, on = true) => ix(pid, Buffer.from([IX.SLAB_KILL, on ? 1 : 0]), [s(authority), w(slab)]);
/** Lock (amount > 0) or release (< 0) quoting margin. target > 0 = auto mode, 0 = manual, undefined = unchanged. */
export const slabFund = (pid: PublicKey, authority: PublicKey, user: PublicKey, market: PublicKey, fast: PublicKey, amount: bigint | number, target?: bigint | number, otherMarkets: PublicKey[] = []) =>
  ix(pid, Buffer.concat([Buffer.from([IX.SLAB_FUND]), i64(amount), target === undefined ? Buffer.alloc(0) : i64(target)]), [s(authority), w(user), r(market), w(fast), ...otherMarkets.map(r)]);
export const slabSettle = (pid: PublicKey, user: PublicKey, market: PublicKey, fast: PublicKey, otherMarkets: PublicKey[] = []) =>
  ix(pid, Buffer.from([IX.SLAB_SETTLE]), [w(user), r(market), w(fast), ...otherMarkets.map(r)]);
/** IOC taker order against maker slabs (and resting book orders when opposite shards are passed). */
export function takeFast(pid: PublicKey, authority: PublicKey, user: PublicKey, market: PublicKey, fast: PublicKey, slabs: PublicKey[], side: number,
  limit: bigint | number, qty: bigint | number, opts: { reduceOnly?: boolean; shards?: PublicKey[]; otherMarkets?: PublicKey[]; signed?: boolean } = {}) {
  const d = Buffer.concat([Buffer.from([IX.TAKE_FAST, side, opts.reduceOnly ? 1 : 0, slabs.length]), u64(limit), u64(qty)]);
  return ix(pid, d, [s(authority), w(user), r(market), w(fast), ...slabs.map(r), ...(opts.shards ?? []).map(w), ...(opts.otherMarkets ?? []).map(r),
    ...(opts.signed ? [r(INSTRUCTIONS_SYSVAR)] : [])]);
}
/** The 64 bytes a price signer signs for one market: magic, market key, px (price units), its slot, its ms clock. */
export const fastPxMessage = (market: PublicKey, px: bigint | number, slot: bigint | number, tsMs: bigint | number) =>
  Buffer.concat([Buffer.from("etfastpx"), market.toBuffer(), u64(px), u64(slot), u64(tsMs)]);
/** Ed25519 program instruction over [pubkey, signature, message] entries, all in its own data (the only layout the program reads).
 *  Put it right before takeFast(..., { signed: true }) or fastPxPush. */
export function ed25519Ix(entries: [PublicKey, Uint8Array, Buffer][]) {
  const n = entries.length, base = 2 + 14 * n; const head: Buffer[] = [Buffer.from([n, 0])], body: Buffer[] = []; let len = 0;
  const put = (x: Buffer) => { const o = base + len; body.push(x); len += x.length; return o; };
  for (const [pk, sig, msg] of entries) {
    const po = put(pk.toBuffer()), so = put(Buffer.from(sig)), mo = put(msg); const h = Buffer.alloc(14);
    [so, 0xffff, po, 0xffff, mo, msg.length, 0xffff].forEach((v, i) => h.writeUInt16LE(v, 2 * i)); head.push(h);
  }
  return new TransactionInstruction({ programId: ED25519_PROGRAM, keys: [], data: Buffer.concat([...head, ...body]) });
}
export const fastPxPush = (pid: PublicKey, fast: PublicKey, market: PublicKey) => ix(pid, Buffer.from([IX.FAST_PX]), [w(fast), r(market), r(INSTRUCTIONS_SYSVAR)]);
export const liquidateFast = (pid: PublicKey, user: PublicKey, market: PublicKey, insurance: PublicKey, fast: PublicKey, slabs: PublicKey[], maxQty: bigint = 2n ** 64n - 1n, otherMarkets: PublicKey[] = []) =>
  ix(pid, Buffer.concat([Buffer.from([IX.LIQUIDATE_FAST, slabs.length]), u64(maxQty)]), [w(user), r(market), w(insurance), w(fast), ...slabs.map(r), ...otherMarkets.map(r)]);

/** Last instruction of a multi-leg transaction: reverts every leg unless positions, token balances and equity land where expected. */
export function assertState(pid: PublicKey, user: PublicKey, markets: [PublicKey, bigint, bigint][] = [], tokens: [PublicKey, bigint][] = [],
  minEquity?: bigint, otherMarkets: PublicKey[] = []) {
  const parts = [Buffer.from([IX.ASSERT, markets.length, tokens.length]), i64(minEquity ?? -(2n ** 63n))];
  for (const [, lo, hi] of markets) parts.push(i64(lo), i64(hi));
  for (const [, m] of tokens) parts.push(u64(m));
  return ix(pid, Buffer.concat(parts), [r(user), ...markets.map(([m]) => r(m)), ...tokens.map(([t]) => r(t)), ...otherMarkets.map(r)]);
}
const key = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
const zero = (b: Buffer, o: number) => b.subarray(o, o + 32).every((x) => x === 0);
export interface Position { market: PublicKey; base: bigint; bidOpen: bigint; askOpen: bigint; nOrders: bigint; cost: bigint; isoMargin: bigint; flags: bigint }
export function decodeUser(b: Buffer) {
  const positions: Position[] = [];
  for (let i = 0; i < 16; i++) {
    const o = 96 + i * 96; if (zero(b, o)) break; // positions are packed at the front
    positions.push({ market: key(b, o), base: b.readBigInt64LE(o + 32), bidOpen: b.readBigUInt64LE(o + 48), askOpen: b.readBigUInt64LE(o + 56),
      nOrders: b.readBigUInt64LE(o + 64), cost: b.readBigInt64LE(o + 72), isoMargin: b.readBigInt64LE(o + 80), flags: b.readBigUInt64LE(o + 88) });
  }
  return { authority: key(b, 8), cash: b.readBigInt64LE(40), tier: b.readBigUInt64LE(48), makerVolume: b.readBigUInt64LE(56), homeVault: key(b, 64), positions };
}
export function decodeFastBook(b: Buffer) {
  const n = Number(b.readBigUInt64LE(48)); const makers = [];
  for (let i = 0; i < n; i++) { const o = 80 + i * 112;
    makers.push({ slab: key(b, o), user: key(b, o + 32), margin: b.readBigInt64LE(o + 64), budget: b.readBigInt64LE(o + 72), base: b.readBigInt64LE(o + 80),
      quote: b.readBigInt64LE(o + 88), volume: b.readBigUInt64LE(o + 96), target: b.readBigInt64LE(o + 104) }); }
  const used = (mi: number, slot: number) => { const o = 80 + 8 * 112 + (mi * 16 + slot) * 8; return { gen: b.readUInt32LE(o), qty: b.readUInt32LE(o + 4) }; };
  // side: 0 both, 1 makers' bids (sellers trade here), 2 makers' asks (buyers trade here)
  const side = b.length >= 2008 ? Number(b.readBigUInt64LE(2000)) : 0;
  // copied from each maker's account at its last settle: position in this market (inventory = inv0 + base), rebate bps
  const ext = makers.map((_, i) => b.length >= 2136 ? { inv0: b.readBigInt64LE(2008 + i * 16), rebateBps: Number(b.readBigUInt64LE(2016 + i * 16)) } : { inv0: 0n, rebateBps: 0 });
  // newest signed price the book has seen (pegged ladders follow it while at most FAST_PX_MAX_SLOTS old)
  const fastPx = b.length >= 2192 ? Number(b.readBigUInt64LE(2168)) : 0, fastSlot = b.length >= 2192 ? Number(b.readBigUInt64LE(2176)) : 0;
  return { market: key(b, 8), idx: Number(b.readBigUInt64LE(40)), feeAccum: b.readBigInt64LE(64), fills: b.readBigUInt64LE(72), makers, used, side, ext, fastPx, fastSlot };
}
export interface Quote { index: number; side: "bid" | "ask"; level: number; px: number; qty: number; gen: number; slot: number }
export function decodeSlab(b: Buffer, marketIdx: number) {
  const quotes: Quote[] = [];
  for (let i = marketIdx << 4; i < (marketIdx + 1) << 4; i++) { const o = 96 + i * 16; const qty = b.readUInt32LE(o + 4);
    if (qty) quotes.push({ index: i, side: (i >> 3) & 1 ? "ask" : "bid", level: i & 7, px: b.readUInt32LE(o), qty, gen: b.readUInt32LE(o + 8), slot: b.readUInt32LE(o + 12) }); }
  return { authority: key(b, 8), user: key(b, 40), killed: b.readBigUInt64LE(88) !== 0n, quotes };
}
/** Maker settings of ladder `lad` (market idx << 1 | side, 1 = ask). */
export function decodeLadder(b: Buffer, lad: number) {
  if (b.length < SIZES.SLAB) return { refPx: 0, tolBps: 0, pegged: false, invMax: 0, freshSlots: 0 };
  const o = 96 + SLAB_QUOTES * 16 + lad * 16, fl = b.readUInt16LE(o + 6);
  return { refPx: b.readUInt32LE(o), tolBps: b.readUInt16LE(o + 4), pegged: (fl & 1) === 1, invMax: b.readUInt32LE(o + 8), freshSlots: fl >> 8 };
}
/** Price a taker gets for a quote level: pegged ladders are oracle + px - 2^31 (0 = unusable). */
export function quotePrice(px: number, oraclePx: number, pegged: boolean) { if (!pegged) return px; const e = oraclePx + px - PEG_BIAS; return e > 0 && e < 2 ** 32 ? e : 0; }
/** slab_quote settings items for one ladder (side 0 bid, 1 ask); they go before the quote items. */
export function ladderItems(marketIdx: number, side: number, o: { peg?: boolean; invCap?: number; refPx?: number; tolBps?: number; freshSlots?: number } = {}): [number, number, number][] {
  const lad = (marketIdx << 1) | side; const out: [number, number, number][] = [[0xc000 | lad, o.invCap ?? 0, (o.peg ? 1 : 0) | ((o.freshSlots ?? 0) << 8)]];
  if (o.tolBps) out.push([0x8000 | lad, o.refPx ?? 0, o.tolBps]);
  return out;
}
export function decodeMarket(b: Buffer) {
  return { admin: key(b, 8), mint: key(b, 40), vault: key(b, 72), insurance: key(b, 104), oracle: key(b, 136), imrBps: b.readBigUInt64LE(216),
    mmrBps: b.readBigUInt64LE(224), oraclePx: b.readBigUInt64LE(280), oracleSlot: b.readBigUInt64LE(296), paused: b.readBigUInt64LE(352),
    nShards: b.readBigUInt64LE(456), markPx: b.readBigUInt64LE(560) };
}
/** Fast-path depth for one market: every approved maker's live quotes minus what takers already used of the same quote generation,
 *  dropped when older than 30 slots or outside ±5% of mark (the program won't fill them). */
export function fastDepth(fast: ReturnType<typeof decodeFastBook>, slabs: Map<string, Buffer>, slot: number, markPx: number, oraclePx: number = markPx) {
  const out: { side: "bid" | "ask"; px: number; qty: number; maker: string }[] = [];
  if (fast.fastPx && slot <= fast.fastSlot + FAST_PX_MAX_SLOTS) oraclePx = fast.fastPx; // the book's signed price stands in while fresh
  fast.makers.forEach((m, mi) => {
    const raw = slabs.get(m.slab.toBase58()); if (!raw) return; const sl = decodeSlab(raw, fast.idx); if (sl.killed || m.budget <= 0n) return;
    for (const sd of [0, 1]) {
      // the maker's protection, as the program applies it: tolerance from the quoted-against oracle, inventory cap
      const lad = decodeLadder(raw, (fast.idx << 1) | sd);
      if (lad.freshSlots && (!fast.fastPx || slot > fast.fastSlot + Math.min(lad.freshSlots, FAST_PX_MAX_SLOTS))) continue;
      if (lad.tolBps && Math.abs(oraclePx - lad.refPx) * 10000 > lad.refPx * lad.tolBps) continue;
      const inv = Number(fast.ext[mi].inv0 + m.base); let room = lad.invMax ? lad.invMax + (sd === 1 ? inv : -inv) : Infinity;
      for (const q of sl.quotes) {
        if ((q.side === "ask" ? 1 : 0) !== sd || (fast.side !== 0 && fast.side !== sd + 1)) continue;
        const px = quotePrice(q.px, oraclePx, lad.pegged);
        if (!px || slot - q.slot > 30 || Math.abs(px - markPx) * 10000 > markPx * 500) continue;
        const u = fast.used(mi, (sd << 3) | q.level); const left = u.gen === q.gen ? Math.max(0, q.qty - u.qty) : q.qty;
        const qty = Math.min(left, Number(m.budget / BigInt(px)), Math.max(0, room)); room -= qty;
        if (qty > 0) out.push({ side: q.side, px, qty, maker: m.user.toBase58() });
      }
    }
  });
  return out.sort((a, b) => (a.side === b.side ? (a.side === "bid" ? b.px - a.px : a.px - b.px) : a.side === "bid" ? -1 : 1));
}

/** Mark price of `market` at which this cross account reaches maintenance, other positions held at their marks (the program's
 *  health terms). null when flat, isolated, or not liquidatable by this market's price alone. */
export function liquidationPrice(user: ReturnType<typeof decodeUser>, markets: Map<string, ReturnType<typeof decodeMarket>>, market: PublicKey): number | null {
  let eqRest = Number(user.cash), mmRest = 0, b: number | null = null, mmr = 0;
  for (const p of user.positions) {
    if (p.flags & 1n) continue;
    const m = markets.get(p.market.toBase58()); if (!m) return null;
    const px = Number(m.markPx || m.oraclePx);
    if (p.market.equals(market)) { b = Number(p.base); mmr = Number(m.mmrBps); continue; }
    eqRest += Number(p.base) * px; mmRest += Math.abs(Number(p.base)) * px * Number(m.mmrBps) / 10000;
  }
  if (!b) return null;
  const den = b - Math.abs(b) * mmr / 10000; if (den === 0) return null;
  const px = (mmRest - eqRest) / den; return px > 0 ? px : null;
}
