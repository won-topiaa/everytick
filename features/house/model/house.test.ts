import { test } from "node:test";
import assert from "node:assert/strict";
import { readFee, sum, JUPITER_SWAP, JUPITER_PERPS } from "./house.ts";

const T = "14s1CkKj8VUZGjW3jeRAA1KLLHuzbULDczRUmHjQEko", RATES = { swapBps: 70, venueBps: 2 };
const tx = (keys: string[], pre: number[], post: number[], extra: object = {}) => ({ blockTime: 1_800_000_000, transaction: { signatures: ["SIG" + keys.length], message: { accountKeys: keys } }, meta: { err: null, preBalances: pre, postBalances: post }, ...extra });

test("a swap that paid us: its fee in dollars and the trade worked back from the rate", () => {
  const r = readFee(tx(["WALLET", T, JUPITER_SWAP], [5e9, 0, 1], [4.7e9, 1_750_000, 1]), T, 150, RATES)!;
  assert.equal(r.kind, "swap"); assert.equal(r.wallet, "WALLET"); assert.equal(r.lamports, 1_750_000);
  assert.ok(Math.abs(r.usd - 0.2625) < 1e-9); assert.ok(Math.abs(r.notionalUsd! - 37.5) < 1e-6);
});
test("a perp order on Jupiter is the venue's kind; money leaving the treasury, a failed transaction, or no treasury are not fees", () => {
  assert.equal(readFee(tx(["W", T, JUPITER_PERPS, JUPITER_SWAP], [1e9, 0, 1, 1], [0.9e9, 100_000, 1, 1]), T, 150, RATES)!.kind, "perps-jupiter");
  assert.equal(readFee(tx([T, "OUT"], [1e9, 0], [0.5e9, 0.5e9]), T, 150, RATES), null);
  assert.equal(readFee(tx(["W", T], [1e9, 0], [0.9e9, 1e5], { meta: { err: { x: 1 }, preBalances: [1e9, 0], postBalances: [0.9e9, 1e5] } }), T, 150, RATES), null);
  assert.equal(readFee(tx(["W", "X"], [1e9, 0], [0.9e9, 1e5]), T, 150, RATES), null);
});
test("the numbers: by source, wallets by window, a line that ends at the total, the newest first in the tape", () => {
  const H = 3_600_000, now = 1_800_000_000_000 + 10 * H;
  const rows = [
    { sig: "a", at: now - 9 * H, wallet: "A", kind: "swap" as const, lamports: 1, usd: 1, notionalUsd: 142.86 },
    { sig: "b", at: now - 2 * H, wallet: "B", kind: "swap" as const, lamports: 1, usd: 2, notionalUsd: 285.71 },
    { sig: "c", at: now - 30 * 60_000, wallet: "A", kind: "perps-gmx" as const, lamports: 1, usd: 0.5, notionalUsd: 2500 },
  ];
  const n = sum(rows, now, { feesUsd: 4, bps: 2 }, RATES);
  assert.equal(n.feesUsd, 7.5);
  assert.deepEqual(n.bySource.map((s) => [s.kind, s.feesUsd]), [["swap", 3], ["perps-jupiter", 0], ["perps-gmx", 0.5], ["perps-phoenix", 4]]);
  assert.equal(n.bySource.find((s) => s.kind === "perps-phoenix")!.volumeUsd, 20_000);
  assert.deepEqual(n.wallets, { day: 2, week: 2, all: 2 });
  const last = n.series[n.series.length - 1];
  assert.equal(last.v, 3.5); // the chain's rows; Phoenix's builder total is one figure, not a line
  assert.equal(last.n, 3); assert.ok(Math.abs(last.vol - 2928.57) < 0.01);
  assert.ok(n.series.every((p, i) => i === 0 || p.v >= n.series[i - 1].v));
  assert.deepEqual(n.tape.map((r) => r.sig), ["c", "b", "a"]);
});
test("nothing yet: zeros, and a line of one point at zero", () => {
  const n = sum([], 1_800_000_000_000, null, RATES);
  assert.equal(n.feesUsd, 0); assert.equal(n.trades, 0); assert.deepEqual(n.series.map((p) => p.v), [0, 0].slice(0, n.series.length));
});
