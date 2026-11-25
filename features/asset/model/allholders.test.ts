import { test } from "node:test";
import assert from "node:assert/strict";
import { b58, pageOf, rankAll, readSlices, summarize } from "./allholders.ts";

const slice = (ownerByte: number, amount: bigint) => { const b = Buffer.alloc(40); b.fill(ownerByte, 0, 32); b.writeBigUInt64LE(amount, 32); return { account: { data: [b.toString("base64"), "base64"] } }; };

test("base58 of 32 bytes", () => {
  assert.equal(b58(new Uint8Array(32)), "11111111111111111111111111111111");
  assert.equal(b58(Uint8Array.from(Buffer.from("0606a8af2b3b2a0a1a0ad66d7ecf9c4ff8e26fe8b5aa36fe2c4d3f0c4f3d4c2b", "hex"))).length >= 43, true);
});
test("token accounts become holders: one owner's accounts add up, empty ones are left out", () => {
  const m = readSlices([slice(1, 500n), slice(2, 0n), slice(1, 250n), slice(3, 1000n)]);
  assert.equal(m.size, 2);
  assert.equal([...m.values()].sort().join(","), "1000,750");
});
test("largest first, with shares, labels and a summary", () => {
  const owners = new Map([["a", 5_000_000n], ["b", 1_000_000n], ["c", 2_000_000n], ["d", 1n]]);
  const rows = rankAll(owners, 6, 100, new Map([["c", "Pool"]]));
  assert.deepEqual(rows.map((r) => r.address), ["a", "c", "b", "d"]);
  assert.equal(rows[0].amount, 5); assert.equal(rows[0].share, 0.05); assert.equal(rows[1].label, "Pool"); assert.equal(rows[0].rank, 1);
  const s = summarize(rows)!;
  assert.equal(s.holders, 4); assert.equal(s.median, 1); assert.equal(s.whales, 3); assert.equal(s.dust, 1);
  assert.ok(Math.abs(s.top10! - 0.08000001) < 1e-9);
  assert.deepEqual(pageOf(rows, 1, 2, "").rows.map((r) => r.address), ["c", "b"]);
  assert.equal(pageOf(rows, 0, 10, "pool").total, 1);
  assert.equal(summarize([]), null);
});
