import { test } from "node:test";
import assert from "node:assert/strict";
import { liqDistanceAt, liqRisk, solve, walkImpact, type Inputs } from "./solve.ts";
import { parseIntent } from "./parse.ts";

const S = ["SOL", "BTC", "ETH"];
const inp: Inputs = {
  perps: [
    { venue: "Phoenix", symbol: "SOL", mark: 140, fundingYear: 0.12, maxLeverage: 20, takerFee: 0.0004, executable: true, costKnown: true },
    { venue: "GMX", symbol: "SOL", mark: 140, fundingYear: 0.05, maxLeverage: 100, takerFee: 0.0006, executable: true, costKnown: true },
    { venue: "Jupiter", symbol: "SOL", mark: 140, fundingYear: null, maxLeverage: 100, takerFee: 0.0006, executable: true, costKnown: false },
    { venue: "Phoenix", symbol: "BTC", mark: 90000, fundingYear: -0.02, maxLeverage: 20, takerFee: 0.0004, executable: true, costKnown: true },
  ],
  yields: [
    { id: "kusdc", name: "USDC supply", venue: "Kamino", apy: 0.06, tvlUsd: 2e8, capRoomUsd: null, queue: false, peg: false },
    { id: "shy", name: "Staked hyUSD", venue: "Hylo", apy: 0.14, tvlUsd: 3e7, capRoomUsd: 400, queue: false, peg: true },
    { id: "jv", name: "Vault", venue: "Jupiter", apy: 0.09, tvlUsd: 1e7, capRoomUsd: null, queue: true, peg: false },
  ],
  xsol: { leverage: 3.2, costYear: 0.08, paused: false, capRoomUsd: null },
  vol: { SOL: 0.045 }, swapCost: 0.001, spot: { SOL: "So11111111111111111111111111111111111111112" },
};
const go = (t: string, usd: number) => solve(parseIntent(t, S)!.intent, inp, usd);

test("liquidation distance and the 2σ price of it", () => {
  assert.ok(Math.abs(liqDistanceAt(2, 20) - 0.475) < 1e-9);
  assert.equal(liqRisk(0.475, 0.045, 7), 0);            // 2σ over a week is ~24%: out of reach
  assert.ok(liqRisk(0.475, 0.045, 30) < 0.05);          // over a month, just within
  assert.ok(liqRisk(0.075, 0.045, 1) > 0);               // 10× for a day is exposed
});

test("SOL 2× with no liquidation: xSOL topped down with SOL; perps lose for having a liquidation price", () => {
  const r = go("SOL 2x long without liquidation 1000 usdc", 1000);
  assert.equal(r.best!.id, "xsol");
  const f = (2 - 1) / (3.2 - 1);
  assert.deepEqual(r.best!.legs.map((l) => l.kind), ["xsol", "swap"]);
  assert.ok(Math.abs((r.best!.legs[0] as { usd: number }).usd - 1000 * f) < 1e-6);
  assert.equal(r.best!.leverage, 2);
  assert.match(r.others[0].lost!, /liquidation price/);
});

test("BTC 2× with no liquidation is refused, and says only SOL has a way", () => {
  const r = go("BTC 2x long no liquidation 500 usdc", 500);
  assert.equal(r.best, null); assert.match(r.refused!, /only SOL/);
});

test("a short where longs pay is paid; the cheaper venue wins and the other says why", () => {
  const r = go("short SOL 3x 1000 usdc for a week", 1000);
  assert.equal(r.best!.id, "perp:Phoenix");
  assert.ok(r.best!.costUsd < 0);                        // funding earned beats fees over a week
  assert.match(r.others[0].lost!, /earns|costs/);
  const jup = solve(parseIntent("short SOL 3x 1000 usdc for a week", S)!.intent, { ...inp, perps: inp.perps.filter((p) => p.venue !== "GMX") }, 1000);
  assert.equal(jup.best!.id, "perp:Phoenix"); assert.match(jup.others[0].lost!, /not read here/);
});

test("dollars at 10%: hyUSD alone cannot take $1000, so a split leads; under the floor is said", () => {
  const r = go("달러로 연 10% 이상 1000달러", 1000);
  assert.equal(r.best!.id, "yield:split");
  assert.ok(r.best!.apy! > 0.1);
  const small = go("earn 20% on 1000 usdc", 1000);
  assert.equal(small.best, null); assert.match(small.refused!, /Nothing pays 20%/);
});

test("delta-neutral: the venue paying shorts most is chosen; none paying is refused", () => {
  const r = go("delta neutral SOL funding 900 usdc", 900);
  assert.equal(r.best!.id, "neutral:Phoenix");
  assert.deepEqual(r.best!.legs.map((l) => l.kind), ["swap", "perp"]);
  const none = solve(parseIntent("delta neutral BTC 900 usdc", S)!.intent, inp, 900);
  assert.match(none.refused!, /not being paid/);
});

test("Jupiter's borrow fee is priced: a long where Phoenix's longs pay funding can go to Jupiter, and says the fee", () => {
  const withBorrow: Inputs = { ...inp, xsol: null, perps: inp.perps.map((p) => p.venue === "Jupiter" ? { ...p, takerFee: 0.0007, borrowYear: { long: 0.03, short: 0.06 }, costKnown: true } : p) };
  const r = solve(parseIntent("long SOL 3x for a month", S)!.intent, withBorrow, 1000);
  assert.ok(r.best);
  // Phoenix: longs pay 12%/yr; GMX 5%; Jupiter 3% borrow: Jupiter's carry is the least ($3,000 for 30 days: $7.40)
  assert.match(r.best!.title, /Jupiter/);
  assert.ok(r.best!.notes.some((n) => /borrow fee of about \$7\.40 /.test(n)));
  // a short pays Jupiter's borrow and is paid funding elsewhere: Jupiter does not win it
  const s = solve(parseIntent("short SOL 3x for a month", S)!.intent, withBorrow, 1000);
  assert.doesNotMatch(s.best!.title, /Jupiter/);
});

test("a loss limit keeps a plan off a venue whose ticket carries no stop", () => {
  const p: Inputs = { ...inp, xsol: null, perps: [{ venue: "Jupiter Perps", symbol: "SOL", mark: 140, fundingYear: null, borrowYear: { long: 0.01, short: 0.01 }, maxLeverage: 100, takerFee: 0.0007, executable: true, costKnown: true, stops: false }, inp.perps[0]] };
  const r = solve(parseIntent("long SOL 3x 1000 usdc max loss 10%", S)!.intent, p, 1000);
  assert.equal(r.best!.id, "perp:Phoenix");
  assert.match(r.others[0].lost!, /cannot carry the stop/);
});

test("an order book's depth is priced: a size past the top moves the price; past the levels read it is not offered", () => {
  // a SOL-like book: a cent either side of 100, then a dollar out
  const book = { mid: 100, asks: [[100.01, 10], [101, 100]] as [number, number][], bids: [[99.99, 10], [99, 100]] as [number, number][] };
  assert.ok(Math.abs(walkImpact(book.asks, 100, 500)! - 0.0001) < 1e-12);
  // past the first level's $1,000.1 the next is a dollar out: the average rises
  assert.ok(walkImpact(book.asks, 100, 1100)! > 0.0001);
  assert.equal(walkImpact(book.asks, 100, 1e6), null);
  const p: Inputs = { ...inp, xsol: null, perps: [{ ...inp.perps[0], book }, { venue: "Jupiter Perps", symbol: "SOL", mark: 100, fundingYear: null, borrowYear: { long: 0.1, short: 0.1 }, maxLeverage: 100, takerFee: 0.0007, executable: true, costKnown: true, stops: false }] };
  // small: Phoenix; past its depth: Jupiter, and Phoenix says why
  assert.equal(solve(parseIntent("long SOL 2x 300 usdc for a day", S)!.intent, p, 300).best!.id, "perp:Phoenix");
  const big = solve(parseIntent("long SOL 3x 20000 usdc for a day", S)!.intent, p, 20000);
  assert.equal(big.best!.id, "perp:Jupiter Perps");
  assert.match(big.others[0].lost!, /does not hold \$60,000/);
  // a pool's fee is only priced up to the size it holds for
  const capped: Inputs = { ...p, perps: p.perps.map((x) => x.venue === "Jupiter Perps" ? { ...x, feeUpTo: 375_000 } : x) };
  assert.match(solve(parseIntent("long SOL 3x 200000 usdc for a day", S)!.intent, capped, 200000).others.find((o) => /Jupiter/.test(o.title))!.lost!, /past \$375k/);
});
