import { test } from "node:test";
import assert from "node:assert/strict";
import { avgMove, releaseAlerts, soonest, whaleAlerts, type RelIndicator, type WhaleEvent } from "./marketalerts.ts";

const ev = (o: Partial<WhaleEvent>): WhaleEvent => ({ id: "a", time: 1000, kind: "open", short: "sp1n…3xpX", symbol: "ZEC", side: "short", notional: 3_100_000, delta: 2_700_000, price: 900, ...o });
test("whales: only big opens/adds/flips, each once, nothing older than the page", () => {
  const told = new Set<string>();
  const a = whaleAlerts([ev({}), ev({ id: "b", delta: 90_000 }), ev({ id: "c", kind: "reduce" }), ev({ id: "d", time: 10 })], told, 500);
  assert.deepEqual(a.map((x) => x.text), ["Whale opened $2.7M short ZEC at 900"]);
  assert.equal(a[0].side, "down");
  assert.equal(whaleAlerts([ev({})], told, 500).length, 0);
});
test("whales: the amount is the dollars the position changed by, as the server sends it", () => {
  // the event behind "Whale added to $978M short BTC at 62,421 · Now $542K short" (owner's screen): a $15.7K change.
  // It is not $978M, and it is not a whale move at all: nothing is said.
  const small = { id: "x", time: 1000, kind: "add" as const, short: "ab…cd", symbol: "BTC", side: "short" as const, notional: 542_000, delta: 15_668, price: 62_421 };
  assert.equal(whaleAlerts([small], new Set(), 500).length, 0);
  const big = whaleAlerts([{ ...small, id: "y", delta: 1_240_000, notional: 3_400_000 }], new Set(), 500);
  assert.deepEqual(big.map((x) => x.text), ["Whale added to $1.2M short BTC at 62,421"]);
  assert.match(big[0].why, /^Now \$3\.4M short/);
});

const cpi: RelIndicator = { id: "cpi", name: "CPI", tier: 1, next: 10_000, unit: "% m/m", digits: 1, past: [
  { time: 5000, value: 0.4, previous: 0.3, moves: { BTC: { "60": -1.2 } } }, { time: 4000, value: 0.3, previous: 0.2, moves: { BTC: { "60": 0.6 } } }, { time: 3000, value: 0.2, previous: 0.2, moves: { BTC: { "60": 0.9 } } }] };
test("releases: why it matters, half an hour before, and the figure once out", () => {
  const m = avgMove(cpi)!; assert.equal(m.n, 3); assert.ok(Math.abs(m.pct - 0.9) < 1e-9);
  const s = soonest([cpi], 10_000_000 - 20 * 60_000)!;
  assert.equal(Math.round(s.inMs / 60_000), 20);
  assert.match(s.why, /0\.9% on average/);
  const told = new Set<string>();
  assert.deepEqual(releaseAlerts([cpi], 10_000_000 - 25 * 60_000, told).map((x) => x.text), ["CPI in 25 min"]);
  assert.equal(releaseAlerts([cpi], 10_000_000 - 24 * 60_000, told).length, 0);
  const out = releaseAlerts([{ ...cpi, next: null }], 5_000_000 + 60_000, told);
  assert.deepEqual(out.map((x) => [x.text, x.side]), [["CPI is out: 0.4% (before 0.3%)", "up"]]);
});

test("a pulled pool is said only for the trader's own tokens, once", async () => {
  const { pullsFor } = await import("./marketalerts.ts");
  const ev = [{ seq: 1, at: 2000, mint: "MINE", kind: "remove", share: 0.9, usd: 50_000 }, { seq: 2, at: 2000, mint: "BUTTHOLE", kind: "remove", share: 1, usd: 27_000 }, { seq: 3, at: 500, mint: "MINE", kind: "remove", share: 1, usd: 90_000 }];
  const told = new Set<string>();
  const rug = (e: { share: number | null }) => (e.share ?? 0) >= 0.5;
  assert.deepEqual(pullsFor(ev, new Set(["MINE"]), told, 1000, rug).map((e) => e.seq), [1]);
  assert.deepEqual(pullsFor(ev, new Set(["MINE"]), told, 1000, rug), []);
  assert.deepEqual(pullsFor(ev, new Set(), new Set(), 1000, rug), []);
});
