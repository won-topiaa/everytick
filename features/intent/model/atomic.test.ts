import { test } from "node:test";
import assert from "node:assert/strict";
import { confirmedBundle, assemble, BUNDLE_MAX, limitIx, order, pack, priceIx, Refusal, spendsNoMore, SYSTEM, tipFor, transferIx, unitPrice, type Leg } from "./atomic.ts";
import { COMPUTE_BUDGET, unitLimit, type PlainIx } from "../../earn/model/combo.ts";

const W = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", TIP = { to: "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5", lamports: 20_000 };
const P = (n: number) => "Prog" + String(n).padStart(40, "1");
const ix = (p: number, accts = 4, dataBytes = 20, signer = W): PlainIx => ({ programId: P(p), accounts: [{ pubkey: signer, isSigner: true, isWritable: true }, ...Array.from({ length: accts - 1 }, (_, i) => ({ pubkey: "Acct" + p + "x" + i, isSigner: false, isWritable: true }))], data: Buffer.alloc(dataBytes).toString("base64") });
const leg = (id: string, size: number, extra: Partial<Leg> = {}): Leg => ({ id, venue: "V", what: "step " + id, ixs: [ix(size, 1, size)], tables: [], units: 200_000, ...extra });
// stand-in for compiling: a fixed header plus each instruction's data and 32 bytes per account it names
const measure = (ixs: PlainIx[]) => 100 + ixs.reduce((s, i) => s + Buffer.from(i.data, "base64").length + 32 * i.accounts.length + 3, 0);

test("budget instructions read back what they set; a tip is a System transfer from the wallet", () => {
  assert.equal(unitLimit(limitIx(600_000)), 600_000);
  assert.equal(unitPrice(priceIx(12_345n)), 12_345n);
  const t = transferIx(W, TIP.to, 20_000), d = Buffer.from(t.data, "base64");
  assert.equal(t.programId, SYSTEM); assert.equal(d.readUInt32LE(0), 2); assert.equal(d.readBigUInt64LE(4), 20_000n);
  assert.deepEqual(t.accounts.map((a) => [a.pubkey, a.isSigner, a.isWritable]), [[W, true, true], [TIP.to, false, true]]);
});

test("a leg that spends a token runs after the one that gives it; a circle is refused", () => {
  const a = leg("buy", 10, { gives: { mint: "X", min: "100" } }), b = leg("supply", 10, { needs: { mint: "X", amount: "100" } }), c = leg("other", 10);
  assert.deepEqual(order([b, c, a]).map((l) => l.id), ["other", "buy", "supply"]);
  const p = leg("p", 10, { gives: { mint: "A", min: "1" }, needs: { mint: "B", amount: "1" } }), q = leg("q", 10, { gives: { mint: "B", min: "1" }, needs: { mint: "A", amount: "1" } });
  assert.throws(() => order([p, q]), Refusal);
  assert.throws(() => order([a, { ...c, id: "buy" }]), /same name/);
});

test("a leg may not spend more than the leg before it is sure to deliver", () => {
  const a = leg("buy", 10, { gives: { mint: "X", min: "100" } });
  assert.equal(spendsNoMore([a, leg("s", 10, { needs: { mint: "X", amount: "100" } })]), null);
  assert.match(spendsNoMore([a, leg("s", 10, { needs: { mint: "X", amount: "101" } })])!, /more than/);
});

test("one transaction: one compute limit for all legs, the highest price, no tip, and the order kept", () => {
  const a = { ...leg("a", 30), ixs: [limitIx(300_000), priceIx(1000n), ix(1, 3, 30)], units: 300_000 }, b = { ...leg("b", 30), ixs: [priceIx(5000n), ix(2, 3, 30)], units: 250_000 };
  const out = pack([a, b], W, measure, TIP);
  assert.equal(out.mode, "single"); assert.equal(out.txs.length, 1);
  const t = out.txs[0];
  assert.equal(t.ixs.filter((i) => i.programId === COMPUTE_BUDGET).length, 2);
  assert.equal(unitLimit(t.ixs[0]), 555_000); assert.equal(unitPrice(t.ixs[1]), 5000n);
  assert.deepEqual(t.ixs.slice(2).map((i) => i.programId), [P(1), P(2)]);
  assert.equal(t.tip, 0); assert.ok(!t.ixs.some((i) => i.programId === SYSTEM));
});

test("legs that do not fit together become a bundle with the tip as the very last instruction", () => {
  const legs = [leg("a", 600), leg("b", 600), leg("c", 600)];
  const out = pack(legs, W, measure, TIP);
  assert.equal(out.mode, "bundle"); assert.equal(out.txs.length, 3);
  const last = out.txs[out.txs.length - 1], end = last.ixs[last.ixs.length - 1];
  assert.equal(end.programId, SYSTEM); assert.equal(end.accounts[1].pubkey, TIP.to);
  assert.equal(out.txs.filter((t) => t.tip > 0).length, 1);
  for (const t of out.txs) assert.ok(t.bytes <= 1232);
});

test("when the last transaction has no room for the tip, its last leg moves to a new one with the tip", () => {
  // b and c fit together (1178 bytes here) but not with the tip (1257): c moves on and carries the tip
  const out = pack([leg("a", 1000), leg("b", 500), leg("c", 500)], W, measure, TIP);
  assert.deepEqual(out.txs.map((t) => t.legs), [["a"], ["b"], ["c"]]);
  assert.deepEqual(out.txs.map((t) => t.tip), [0, 0, TIP.lamports]);
});

test("only a lone leg with no room for the tip leaves it a transaction of its own", () => {
  const out = pack([leg("a", 1050), leg("b", 1050)], W, measure, TIP);
  assert.equal(out.txs.length, 3); assert.deepEqual(out.txs[2].legs, []); assert.equal(out.txs[2].tip, TIP.lamports);
});

test("compute counts too: legs over the chain's limit together are split", () => {
  const out = pack([{ ...leg("a", 10), units: 900_000 }, { ...leg("b", 10), units: 900_000 }], W, measure, TIP);
  assert.equal(out.mode, "bundle");
});

test("a venue that builds its own transaction is always alone", () => {
  const out = pack([leg("a", 10), leg("phoenix", 10, { alone: true }), leg("c", 10)], W, measure, TIP);
  assert.deepEqual(out.txs.map((t) => t.legs), [["a"], ["phoenix"], ["c"]]);
});

test("refused: more than a bundle can carry, a leg too big alone, a signer other than the wallet", () => {
  assert.throws(() => pack(Array.from({ length: BUNDLE_MAX + 1 }, (_, i) => leg("l" + i, 1000)), W, measure, TIP), /at most 5/);
  assert.throws(() => pack([leg("huge", 1300)], W, measure, TIP), /too large/);
  const other = { ...leg("o", 10), ixs: [ix(9, 2, 10, "Other111111111111111111111111111111111111111")] };
  assert.throws(() => pack([other], W, measure, TIP), /signature other than/);
});

test("the tip: the recent median, at least the floor, at most 0.01 SOL", () => {
  assert.equal(tipFor(null), 10_000); assert.equal(tipFor(2_500), 10_000); assert.equal(tipFor(48_123.2), 48_124); assert.equal(tipFor(5e9), 10_000_000);
});

test("assembling no legs with a tip is a valid tip-only transaction", () => {
  const t = assemble([], W, TIP);
  assert.equal(t.ixs.length, 2); assert.equal(t.ixs[1].programId, SYSTEM);
});

test("bundle completion requires its own successful confirmed receipt and transaction signatures", () => {
  const row = { bundle_id: "id", slot: 42, transactions: ["signature"], confirmation_status: "confirmed", err: { Ok: null } };
  assert.ok(confirmedBundle(row, "id"));
  assert.ok(confirmedBundle({ ...row, confirmation_status: "finalized", err: null }, "id"));
  assert.equal(confirmedBundle(row, "different"), false);
  for (const changed of [{ err: { Err: "temporary" } }, { err: undefined }, { transactions: [] }, { slot: 0 }, { confirmation_status: "processed" }]) {
    assert.equal(confirmedBundle({ ...row, ...changed }, "id"), false);
  }
});
