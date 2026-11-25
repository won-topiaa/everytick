import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ATA_PROGRAM, BIN_ARRAY_BYTES, BIN_ARRAY_SIZE, COMPUTE_BUDGET, POSITION_BYTES, LB_PROGRAM, MAX_WIDTH, MEMO, SYSTEM, TOKEN, WSOL,
  addInstructions, removeInstructions, toleranceBins, unitsFor,
  binArrayIndex, binArraySeed, binArraysFor, binPrice, ixAdd, ixAta, ixClaimFee, ixClaimReward, ixCloseIfEmpty, ixInitBinArray, ixInitPosition, ixRemove, ixUnitLimit, ixUnitPrice, ixUnwrap, ixWrap,
  planRange, positionHolds, readBinArray, readPool, readPosition, refuseLp, refusePool, shapeHoldings, slipBins, stepsAway, unitsOf, withinBitmap, WIDTHS,
  type PoolAccounts, type Range,
} from "./dlmm.ts";
import type { PlainIx } from "./combo.ts";

const fx = (name: string) => readFileSync(new URL("./fixtures/dlmm/" + name, import.meta.url), "utf8");
const bytes = (name: string) => Uint8Array.from(Buffer.from(fx(name), "base64"));
const meta = JSON.parse(fx("meta.json")) as { pool: string; position: string; binArray: string; holds: { x: string; y: string } };
const open = JSON.parse(fx("open.json")) as { payer: string; instructions: PlainIx[] };
const withdraw = JSON.parse(fx("withdraw.json")) as { payer: string; instructions: PlainIx[] };
const data = (ix: PlainIx) => { const b = Buffer.from(ix.data, "base64"); return new DataView(b.buffer, b.byteOffset, b.byteLength); };
/**
 * Ours against the real one: same program, same accounts in the same order, the same bytes of data. A real
 * transaction records each account's flags once for the whole transaction, so the real instruction can show an
 * account as signing or writable because another instruction needed it so: ours must never ask for more.
 */
function same(mine: PlainIx, real: PlainIx) {
  assert.equal(mine.programId, real.programId);
  assert.equal(mine.data, real.data);
  assert.deepEqual(mine.accounts.map((a) => a.pubkey), real.accounts.map((a) => a.pubkey));
  mine.accounts.forEach((a, i) => { assert.ok(!a.isSigner || real.accounts[i].isSigner, "signer " + i); assert.ok(!a.isWritable || real.accounts[i].isWritable, "writable " + i); });
}
const lb = (tx: { instructions: PlainIx[] }) => tx.instructions.filter((i) => i.programId === LB_PROGRAM);

// --- reading real accounts ------------------------------------------------------------------------------------

test("a real pool account reads as the pool it is", () => {
  const p = readPool(bytes("pool.b64"));
  assert.ok(p);
  assert.equal(p.mintX, "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN");
  assert.equal(p.mintY, WSOL);
  assert.equal(p.binStep, 80);
  assert.equal(p.status, 0);
  assert.equal(p.pairType, 0);
  assert.deepEqual(p.rewards, []);
  assert.equal(refusePool(p), null);
  // JUP was about 0.0031 SOL when this was saved
  const price = binPrice(p.activeId, p.binStep, 6, 9);
  assert.ok(price > 0.002 && price < 0.005, String(price));
});

test("a real position reads with its pool, owner and range, and holds what the chain says it holds", () => {
  const pos = readPosition(bytes("position.b64"));
  assert.ok(pos);
  assert.equal(pos.pool, meta.pool);
  assert.equal(pos.owner, "2kp4ALJXnPAcfHrXiUTiefiKWXCj1Vsd241F991yq32m");
  assert.equal(pos.lower, 103); assert.equal(pos.upper, 109);
  assert.equal(pos.shares.length, 7);
  assert.equal(pos.lockRelease, 0n);
  const arr = readBinArray(bytes("binarray.b64"));
  assert.ok(arr);
  assert.equal(arr.pool, meta.pool);
  assert.equal(arr.index, binArrayIndex(pos.lower));
  assert.equal(arr.bins.length, BIN_ARRAY_SIZE);
  const h = positionHolds(pos, new Map([[arr.index, arr.bins]]));
  // the same figures Meteora's own library reported for this position at that moment
  assert.equal(String(h.x), meta.holds.x); assert.equal(String(h.y), meta.holds.y);
  assert.equal(h.x, 0n); assert.equal(h.y, 23266700169n);
  assert.equal(h.complete, true);
});

test("what is not that kind of account reads as nothing", () => {
  assert.equal(readPool(bytes("position.b64")), null);
  assert.equal(readPosition(bytes("pool.b64")), null);
  assert.equal(readBinArray(bytes("pool.b64")), null);
  assert.equal(readPool(new Uint8Array(10)), null);
  // the sizes the chain's set-aside is worked out from are the real accounts' sizes
  assert.equal(bytes("position.b64").length, POSITION_BYTES);
  assert.equal(bytes("binarray.b64").length, BIN_ARRAY_BYTES);
  assert.equal(readPosition(new Uint8Array(0)), null);
});

test("a position whose bin array is missing says its figure is not complete", () => {
  const pos = readPosition(bytes("position.b64"))!;
  const h = positionHolds(pos, new Map());
  assert.equal(h.complete, false); assert.equal(h.x, 0n); assert.equal(h.y, 0n);
});

test("a pool that is closed or restricted is refused in a sentence", () => {
  const p = readPool(bytes("pool.b64"))!;
  assert.match(refusePool({ ...p, status: 1 })!, /not taking deposits/);
  assert.match(refusePool({ ...p, pairType: 1 })!, /restricts/);
});

// --- encoders against real transactions, byte for byte ---------------------------------------------------------

test("opening a position: our instruction equals the real one", () => {
  const real = lb(open)[0], d = data(real);
  const mine = ixInitPosition(real.accounts[0].pubkey, real.accounts[1].pubkey, real.accounts[2].pubkey, real.accounts[6].pubkey, d.getInt32(8, true), d.getInt32(12, true));
  same(mine, real);
  assert.deepEqual(mine.accounts.slice(0, 2).map((a) => [a.isSigner, a.isWritable]), [[true, true], [true, true]]);
});

test("adding liquidity: our instruction equals the real one", () => {
  const real = lb(open)[1], d = data(real), a = real.accounts.map((x) => x.pubkey);
  assert.equal(real.accounts.length > 14, true);
  const p: PoolAccounts = { pool: a[1], reserveX: a[5], reserveY: a[6], mintX: a[7], mintY: a[8], programX: a[10], programY: a[11], eventAuthority: a[12] };
  const mine = ixAdd(p, a[0], a[9], a[3], a[4], a.slice(14), { x: d.getBigUint64(8, true), y: d.getBigUint64(16, true), activeId: d.getInt32(24, true), slipBins: d.getInt32(28, true), lower: d.getInt32(32, true), upper: d.getInt32(36, true), favorX: Buffer.from(real.data, "base64")[41] === 1 });
  same(mine, real);
  // this one put in the first token alone, so the active bin was told to take it
  assert.equal(d.getBigUint64(16, true), 0n); assert.equal(Buffer.from(real.data, "base64")[41], 1);
  assert.equal(a[2], LB_PROGRAM);
  assert.equal(mine.accounts[9].isSigner, true);
  assert.ok(mine.accounts.slice(14).every((x) => x.isWritable));
});

test("withdrawing, collecting fees and closing: our instructions equal the real ones", () => {
  const [remove, claim, close] = lb(withdraw);
  const r = remove.accounts.map((x) => x.pubkey), dr = data(remove);
  const p: PoolAccounts = { pool: r[1], reserveX: r[5], reserveY: r[6], mintX: r[7], mintY: r[8], programX: r[10], programY: r[11], eventAuthority: r[13], bitmapExt: r[2] === LB_PROGRAM ? undefined : r[2] };
  assert.equal(r[12], MEMO);
  same(ixRemove(p, r[0], r[9], r[3], r[4], r.slice(15), dr.getInt32(8, true), dr.getInt32(12, true), dr.getUint16(16, true)), remove);
  // without the extension the program's own address stands in its place
  assert.equal(ixRemove({ ...p, bitmapExt: undefined }, r[0], r[9], r[3], r[4], [], 0, 1, 10_000).accounts[2].pubkey, LB_PROGRAM);
  assert.equal(dr.getUint16(16, true), 10_000);
  const c = claim.accounts.map((x) => x.pubkey), dc = data(claim);
  same(ixClaimFee(p, c[1], c[2], c[5], c[6], c.slice(14), dc.getInt32(8, true), dc.getInt32(12, true)), claim);
  same(ixCloseIfEmpty(close.accounts[0].pubkey, close.accounts[1].pubkey, close.accounts[3].pubkey), close);
  assert.equal(close.accounts[2].pubkey, close.accounts[1].pubkey);   // the rent returns to the wallet itself
});

test("the small instructions around them equal the real ones too", () => {
  const limit = withdraw.instructions[0];
  assert.equal(limit.programId, COMPUTE_BUDGET);
  same(ixUnitLimit(data(limit).getUint32(1, true)), limit);
  const ata = withdraw.instructions.find((i) => i.programId === ATA_PROGRAM)!;
  const a = ata.accounts.map((x) => x.pubkey);
  same(ixAta(a[0], a[1], a[2], a[3], a[5]), ata);
  const price = open.instructions.find((i) => i.programId === COMPUTE_BUDGET && Buffer.from(i.data, "base64")[0] === 3)!;
  same(ixUnitPrice(Number(data(price).getBigUint64(1, true))), price);
});

test("wrapping and unwrapping SOL", () => {
  const [move, sync] = ixWrap("Wallet1111111111111111111111111111111111111", "Ata11111111111111111111111111111111111111111", 1_500_000_000n);
  assert.equal(move.programId, SYSTEM);
  const d = data(move);
  assert.equal(d.getUint32(0, true), 2); assert.equal(d.getBigUint64(4, true), 1_500_000_000n);
  assert.deepEqual(move.accounts.map((a) => [a.isSigner, a.isWritable]), [[true, true], [false, true]]);
  assert.equal(sync.programId, TOKEN); assert.equal(Buffer.from(sync.data, "base64")[0], 17);
  const close = ixUnwrap("Wallet1111111111111111111111111111111111111", "Ata11111111111111111111111111111111111111111");
  assert.equal(Buffer.from(close.data, "base64")[0], 9);
  assert.equal(close.accounts[1].pubkey, "Wallet1111111111111111111111111111111111111");
  assert.equal(close.accounts[2].isSigner, true);
});

test("a new bin array is asked for by its signed index", () => {
  const ix = ixInitBinArray("Pool", "Arr", "Wallet", -3);
  assert.equal(data(ix).getBigInt64(8, true), -3n);
  assert.deepEqual(ix.accounts.map((a) => a.pubkey), ["Pool", "Arr", "Wallet", SYSTEM]);
  assert.deepEqual([...binArraySeed(-1)], [255, 255, 255, 255, 255, 255, 255, 255]);
  assert.deepEqual([...binArraySeed(2)], [2, 0, 0, 0, 0, 0, 0, 0]);
});

// --- bins, ranges, amounts --------------------------------------------------------------------------------------

test("bins map to bin arrays by floor division, negatives included", () => {
  assert.equal(binArrayIndex(0), 0); assert.equal(binArrayIndex(69), 0); assert.equal(binArrayIndex(70), 1);
  assert.equal(binArrayIndex(-1), -1); assert.equal(binArrayIndex(-70), -1); assert.equal(binArrayIndex(-71), -2);
  assert.deepEqual(binArraysFor(103, 109), [1]);
  assert.deepEqual(binArraysFor(60, 75), [0, 1]);
  assert.deepEqual(binArraysFor(-5, 5), [-1, 0]);
  assert.equal(withinBitmap(-35840, 35839), true);
  assert.equal(withinBitmap(-35841, 0), false);
  assert.equal(withinBitmap(0, 35840), false);
});

test("a range with both tokens is centred, a one-sided one starts at the price, and none is wider than a position", () => {
  for (const w of WIDTHS) {
    const both = planRange(142, 80, true, true, w)!, x = planRange(142, 80, true, false, w)!, y = planRange(142, 80, false, true, w)!;
    assert.equal(142 - both.lower, both.upper - 142);
    assert.equal(both.side, "both");
    assert.equal(x.lower, 142); assert.ok(x.upper > 142); assert.equal(x.side, "x"); assert.equal(x.below, 0);
    assert.equal(y.upper, 142); assert.ok(y.lower < 142); assert.equal(y.side, "y"); assert.equal(y.above, 0);
    for (const r of [both, x, y]) assert.ok(r.upper - r.lower + 1 <= MAX_WIDTH, w);
    assert.ok(both.below < 0 && both.above > 0);
  }
  assert.equal(planRange(142, 80, false, false, "medium"), null);
  // ±15 steps of 0.8% is about ±12.7% up and −11.3% down
  const m = planRange(0, 80, true, true, "medium")!;
  assert.ok(Math.abs(m.above - 0.1269) < 0.001, String(m.above));
  assert.ok(Math.abs(m.below + 0.1127) < 0.001, String(m.below));
  assert.ok(planRange(0, 80, true, true, "tight")!.above < m.above && m.above < planRange(0, 80, true, true, "wide")!.above);
});

test("price steps: one step is the bin step, and the price of a bin follows from it", () => {
  assert.ok(Math.abs(stepsAway(1, 25) - 0.0025) < 1e-12);
  assert.equal(stepsAway(0, 80), 0);
  assert.ok(Math.abs(binPrice(0, 80, 6, 6) - 1) < 1e-12);
  assert.ok(Math.abs(binPrice(1, 100, 9, 6) - 1010) < 1e-9);
});

test("the tolerance in bins is at least one and rounds up", () => {
  assert.equal(slipBins(1, 80), 2);      // 1% over 0.8% steps
  assert.equal(slipBins(1, 100), 1);
  assert.equal(slipBins(1, 1), 100);
  assert.equal(slipBins(0.1, 400), 1);
});

test("amounts in text become raw units exactly, or nothing", () => {
  assert.equal(unitsOf("1.5", 6), 1_500_000n);
  assert.equal(unitsOf("0.000001", 6), 1n);
  assert.equal(unitsOf(".5", 9), 500_000_000n);
  assert.equal(unitsOf("12", 0), 12n);
  assert.equal(unitsOf("1.50000000", 6), 1_500_000n);        // trailing zeros past the token's digits are harmless
  assert.equal(unitsOf("0.0000001", 6), null);               // finer than the token divides
  assert.equal(unitsOf("123456789012.123456789", 9), 123456789012123456789n > 0xffffffffffffffffn ? null : 123456789012123456789n);
  assert.equal(unitsOf("99999999999999999999", 0), null);    // more than a u64 holds
  for (const bad of ["", ".", "abc", "1e5", "-1", "1,5", "1.2.3", " "]) assert.equal(unitsOf(bad, 6), null, JSON.stringify(bad));
  assert.equal(unitsOf("0", 6), 0n);
});

// --- the gate before a wallet sees anything ----------------------------------------------------------------------

test("a real opening transaction passes the gate only for its own wallet and its own position", () => {
  const position = lb(open)[0].accounts[1].pubkey;
  assert.equal(refuseLp(open.payer, open.payer, open.instructions, position, 900), null);
  assert.match(refuseLp(open.payer, open.payer, open.instructions, null, 900)!, /other than this wallet/);
  assert.match(refuseLp("Other", open.payer, open.instructions, position, 900)!, /not paid by this wallet/);
  assert.match(refuseLp(open.payer, open.payer, open.instructions, position, 1233)!, /too large/);
  // this wallet's own instructions that open nothing, when a position was asked for (the two fixtures are one person's)
  assert.equal(open.payer, withdraw.payer);
  assert.match(refuseLp(withdraw.payer, withdraw.payer, lb(withdraw), position, 900)!, /does not open/);
  // instructions another wallet signs
  assert.match(refuseLp("Other", "Other", lb(withdraw), null, 900)!, /not signed by this wallet/);
});

test("a real withdrawal passes with no second signer, and an unknown program stops it", () => {
  assert.equal(refuseLp(withdraw.payer, withdraw.payer, withdraw.instructions, null, 900), null);
  const odd: PlainIx = { programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", accounts: [], data: "" };
  assert.match(refuseLp(withdraw.payer, withdraw.payer, [...withdraw.instructions, odd], null, 900)!, /does not expect/);
  const extra: PlainIx = { programId: SYSTEM, accounts: [{ pubkey: "Someone", isSigner: true, isWritable: true }], data: "" };
  assert.match(refuseLp(withdraw.payer, withdraw.payer, [...withdraw.instructions, extra], null, 900)!, /other than this wallet/);
});

// --- what a wallet has in pools -----------------------------------------------------------------------------------

test("a wallet's pools are shaped from the service's answer, filtered to one token when asked", () => {
  const raw = { pools: [
    { poolAddress: meta.pool, binStep: 80, tokenXMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", tokenYMint: WSOL, tokenX: "JUP", tokenY: "SOL", balances: "120.5", unclaimedFees: "3.25", listPositions: [meta.position, "not an address"], positionsOutOfRange: [meta.position, meta.binArray] },
    { poolAddress: meta.binArray, binStep: 4, tokenXMint: WSOL, tokenYMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", tokenX: "SOL", tokenY: "USDC", balances: "900", unclaimedFees: "", listPositions: [meta.position] },
    { poolAddress: meta.pool, tokenXMint: WSOL, tokenYMint: WSOL, listPositions: [meta.position] },   // the same pool twice
    { poolAddress: meta.position, tokenXMint: WSOL, tokenYMint: WSOL, listPositions: [] },             // nothing in it
    { poolAddress: "x" }, null,
  ] };
  const all = shapeHoldings(raw);
  assert.deepEqual(all.map((h) => h.name), ["SOL-USDC", "JUP-SOL"]);   // largest first
  assert.equal(all[1].balanceUsd, 120.5); assert.equal(all[1].feesUsd, 3.25);
  assert.deepEqual(all[1].positions, [meta.position]);
  assert.deepEqual(all[1].outOfRange, [meta.position]);                  // only positions that are in the list
  assert.equal(all[0].feesUsd, 0);
  assert.deepEqual(shapeHoldings(raw, "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN").map((h) => h.name), ["JUP-SOL"]);
  assert.deepEqual(shapeHoldings(null), []); assert.deepEqual(shapeHoldings({ pools: "no" }), []);
});

// --- flags exactly as the program's interface gives them (a real transaction cannot show a flag we dropped) -------

const flags = (ix: PlainIx) => ix.accounts.map((a) => (a.isWritable ? "w" : "") + (a.isSigner ? "s" : "") || "-").join(" ");
const P: PoolAccounts = { pool: "Pool", mintX: "MintX", mintY: "MintY", reserveX: "ResX", reserveY: "ResY", programX: TOKEN, programY: TOKEN, eventAuthority: "Event" };

test("every account is writable or signing exactly where the program's interface says", () => {
  assert.equal(flags(ixInitPosition("W", "Pos", "Pool", "Event", 0, 10)), "ws ws - s - - - -");
  assert.equal(flags(ixInitBinArray("Pool", "Arr", "W", 0)), "- w ws -");
  assert.equal(flags(ixAdd(P, "Pos", "W", "Ux", "Uy", ["A1", "A2"], { x: 1n, y: 1n, activeId: 0, slipBins: 1, lower: -1, upper: 1, favorX: false })), "w w - w w w w - - s - - - - w w");
  assert.equal(flags(ixAdd({ ...P, bitmapExt: "Ext" }, "Pos", "W", "Ux", "Uy", [], { x: 1n, y: 0n, activeId: 0, slipBins: 1, lower: 0, upper: 1, favorX: true })), "w w w w w w w - - s - - - -");
  assert.equal(flags(ixRemove(P, "Pos", "W", "Ux", "Uy", ["A1"], 0, 1, 10_000)), "w w - w w w w - - s - - - - - w");
  assert.equal(flags(ixClaimFee(P, "Pos", "W", "Ux", "Uy", ["A1"], 0, 1)), "w w s w w w w - - - - - - - w");
  assert.equal(flags(ixCloseIfEmpty("Pos", "W", "Event")), "w s w - -");
  assert.equal(flags(ixAta("W", "Ata", "W", "Mint", TOKEN)), "ws w - - - -");
  assert.equal(flags(ixUnwrap("W", "Ata")), "w w s");
});

// --- the tolerance stays inside the range ---------------------------------------------------------------------------

test("the price tolerance is never more than a fifth of the range, and never none", () => {
  // small steps: 1% is 25 bins, far more than an 11-bin range; a deposit that far off landed empty in simulation
  assert.equal(slipBins(1, 4), 25);
  assert.equal(toleranceBins(1, 4, 100, 110), 2);
  assert.equal(toleranceBins(1, 4, 100, 130), 6);
  assert.equal(toleranceBins(1, 4, 100, 168), 13);
  // large steps: the percentage is already the smaller bound
  assert.equal(toleranceBins(1, 80, 100, 168), 2);
  assert.equal(toleranceBins(1, 400, 100, 110), 1);
  assert.equal(toleranceBins(1, 1, 5, 5), 1);
  for (const w of WIDTHS) for (const [hx, hy] of [[true, true], [true, false], [false, true]] as const) for (const step of [1, 4, 10, 25, 80, 200]) {
    const r = planRange(0, step, hx, hy, w)!;
    assert.ok(toleranceBins(1, step, r.lower, r.upper) * 5 <= r.upper - r.lower + 1, w + " " + step);
  }
});

test("pool kinds: the three open ones pass, the permissioned and the unknown do not", () => {
  const p = readPool(bytes("pool.b64"))!;
  for (const t of [0, 2, 3]) assert.equal(refusePool({ ...p, pairType: t }), null, String(t));
  for (const t of [1, 4, 9]) assert.match(refusePool({ ...p, pairType: t })!, /restricts/, String(t));
});

// --- a whole deposit and a whole withdrawal ----------------------------------------------------------------------

const U = { wallet: "W", userX: "Ux", userY: "Uy" };
const kinds = (ixs: PlainIx[]) => ixs.map((i) => (i.programId === LB_PROGRAM ? "lb" + Buffer.from(i.data, "base64")[0] : i.programId === ATA_PROGRAM ? "ata" : i.programId === SYSTEM ? "move" : i.programId === TOKEN ? "tok" + Buffer.from(i.data, "base64")[0] : "?")).join(" ");
const INIT = "lb219", NEWARR = "lb35", ADD = "lb3", REMOVE = "lb204", CLAIM = "lb112", CLOSE = "lb59";
const range = (side: Range["side"], lower: number, upper: number): Range => ({ side, lower, upper, below: 0, above: 0 });

test("a deposit with no SOL in the pair: open, two token accounts, add; nothing wrapped", () => {
  const ixs = addInstructions(P, U, "Pos", range("both", -5, 5), 10n, 20n, 0, 2, [{ key: "A-1", index: -1, exists: true }, { key: "A0", index: 0, exists: true }]);
  assert.equal(kinds(ixs), [INIT, "ata", "ata", ADD].join(" "));
  const add = ixs[3], d = data(add);
  assert.deepEqual([d.getBigUint64(8, true), d.getBigUint64(16, true), d.getInt32(24, true), d.getInt32(28, true), d.getInt32(32, true), d.getInt32(36, true)], [10n, 20n, 0, 2, -5, 5]);
  assert.equal(Buffer.from(add.data, "base64")[41], 0);                       // both tokens: the active bin takes the second
  assert.deepEqual(add.accounts.slice(14).map((a) => a.pubkey), ["A-1", "A0"]);
  assert.deepEqual(data(ixs[0]).getInt32(12, true), 11);                      // the position is as wide as the range
});

test("only the first token: the active bin is told to take it; only the second: it is not", () => {
  const x = addInstructions(P, U, "Pos", range("x", 0, 10), 5n, 0n, 0, 2, [{ key: "A0", index: 0, exists: true }]);
  assert.equal(Buffer.from(x[x.length - 1].data, "base64")[41], 1);
  const y = addInstructions(P, U, "Pos", range("y", -10, 0), 0n, 5n, 0, 2, [{ key: "A-1", index: -1, exists: true }, { key: "A0", index: 0, exists: true }]);
  assert.equal(Buffer.from(y[y.length - 1].data, "base64")[41], 0);
});

test("SOL as either side is wrapped by exactly what goes in and unwrapped after; SOL not going in is not moved", () => {
  const solY = { ...P, mintY: WSOL }, solX = { ...P, mintX: WSOL };
  const a = addInstructions(solY, U, "Pos", range("both", -5, 5), 10n, 777n, 0, 2, [{ key: "A0", index: 0, exists: true }]);
  assert.equal(kinds(a), [INIT, "ata", "ata", "move", "tok17", ADD, "tok9"].join(" "));
  assert.equal(data(a[3]).getBigUint64(4, true), 777n); assert.equal(a[3].accounts[1].pubkey, "Uy"); assert.equal(a[6].accounts[0].pubkey, "Uy");
  const b = addInstructions(solX, U, "Pos", range("x", 0, 10), 555n, 0n, 0, 2, [{ key: "A0", index: 0, exists: true }]);
  assert.equal(data(b[3]).getBigUint64(4, true), 555n); assert.equal(b[3].accounts[1].pubkey, "Ux");
  // the other token alone goes in: no SOL is moved, but the wrapped account made for the pair is still closed
  const c = addInstructions(solY, U, "Pos", range("x", 0, 10), 10n, 0n, 0, 2, [{ key: "A0", index: 0, exists: true }]);
  assert.equal(kinds(c), [INIT, "ata", "ata", ADD, "tok9"].join(" "));
});

test("bin arrays that do not exist yet are created before the deposit, and only those", () => {
  const ixs = addInstructions(P, U, "Pos", range("both", 60, 80), 1n, 1n, 70, 2, [{ key: "A0", index: 0, exists: true }, { key: "A1", index: 1, exists: false }]);
  assert.equal(kinds(ixs), [INIT, NEWARR, "ata", "ata", ADD].join(" "));
  assert.equal(ixs[1].accounts[1].pubkey, "A1"); assert.equal(data(ixs[1]).getBigInt64(8, true), 1n);
  assert.deepEqual(ixs[4].accounts.slice(14).map((a) => a.pubkey), ["A0", "A1"]);
});

test("a withdrawal: everything out, fees, close; an emptied position skips the removal; a never-funded one is only closed", () => {
  const full = removeInstructions(P, U, "Pos", { lower: 3, upper: 9, shares: [0n, 5n] }, ["A0"]);
  assert.equal(kinds(full), ["ata", "ata", REMOVE, CLAIM, CLOSE].join(" "));
  const d = data(full[2]);
  assert.deepEqual([d.getInt32(8, true), d.getInt32(12, true), d.getUint16(16, true)], [3, 9, 10_000]);
  assert.equal(kinds(removeInstructions(P, U, "Pos", { lower: 3, upper: 9, shares: [0n, 0n] }, ["A0"])), ["ata", "ata", CLAIM, CLOSE].join(" "));
  assert.equal(kinds(removeInstructions(P, U, "Pos", { lower: 3, upper: 9, shares: [0n] }, [])), CLOSE);
  assert.equal(kinds(removeInstructions({ ...P, mintX: WSOL }, U, "Pos", { lower: 3, upper: 9, shares: [1n] }, ["A0"])), ["ata", "ata", REMOVE, CLAIM, CLOSE, "tok9"].join(" "));
});

test("the compute limit is a quarter over what was used, within the chain's most", () => {
  assert.equal(unitsFor(100_000), 145_000);
  assert.equal(unitsFor(611_000), 783_750);
  assert.equal(unitsFor(1_300_000), 1_400_000);
});

// --- a pool that pays a reward ---------------------------------------------------------------------------------------

const claim = JSON.parse(fx("claim-reward.json")) as { payer: string; pool: string; instructions: PlainIx[] };
const JTO = "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL";

test("a real pool with a reward reads with the reward's token and the vault it is paid from", () => {
  const p = readPool(bytes("pool-reward.b64"))!;
  assert.deepEqual(p.rewards, [{ index: 0, mint: JTO, vault: "FD7ydpv3Yi9SsX72aafGuzfP8TsVdBRRTtKn9tW8piUr" }]);
  assert.equal(p.mintX, "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN");
});

test("collecting a reward: our instruction equals the real one, and it sits between the fees and the close", () => {
  const ours = lb(claim);
  const real = ours.find((i) => Buffer.from(i.data, "base64")[0] === 190)!;
  const a = real.accounts.map((x) => x.pubkey), d = data(real);
  const p: PoolAccounts = { pool: a[0], mintX: "", mintY: "", reserveX: "", reserveY: "", programX: TOKEN, programY: TOKEN, eventAuthority: a[8] };
  assert.equal(a[0], claim.pool); assert.equal(a[4], JTO); assert.equal(a[7], MEMO); assert.equal(a[9], LB_PROGRAM);
  const reward = { index: Number(d.getBigUint64(8, true)), mint: a[4], vault: a[3], program: a[6], userAccount: a[5] };
  const mine = ixClaimReward(p, a[1], a[2], reward, a.slice(10), d.getInt32(16, true), d.getInt32(20, true));
  same(mine, real);
  assert.equal(flags(mine), "w w s w - w - - - -" + " w".repeat(a.length - 10));
  assert.equal(reward.index, 0); assert.equal(reward.vault, readPool(bytes("pool-reward.b64"))!.rewards[0].vault);
  // the real transaction's order: remove, fees, reward, close
  assert.deepEqual(ours.map((i) => Buffer.from(i.data, "base64")[0]), [204, 112, 190, 59]);
  // and ours puts it in the same place, after making sure the wallet has an account for the reward's token
  const r = { index: 0, mint: JTO, vault: "Vault", program: TOKEN, userAccount: "Ur" };
  const all = removeInstructions(P, U, "Pos", { lower: 3, upper: 9, shares: [1n] }, ["A0"], [r]);
  assert.equal(kinds(all), ["ata", "ata", REMOVE, CLAIM, "ata", "lb190", CLOSE].join(" "));
  assert.equal(all[4].accounts[1].pubkey, "Ur"); assert.equal(all[4].accounts[3].pubkey, JTO);
  // a never-funded position is only closed, rewards or not
  assert.equal(kinds(removeInstructions(P, U, "Pos", { lower: 3, upper: 9, shares: [0n] }, [], [r])), CLOSE);
});
