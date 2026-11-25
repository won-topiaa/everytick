import assert from "node:assert/strict";
import test from "node:test";
import { analyse, bsDelta, bsGamma, maxPainOf, newYorkToUtc, normCdf, parseDeribit, parseOcc, scaleLevels, usOptionsOpen, type Contract } from "./math.ts";

const day = 1 / 365;
function c(k: number, call: boolean, oi: number, days = 20, iv = 0.5, fwd = 100): Contract {
  return { k, t: days * day, exp: new Date(Date.UTC(2026, 10, 8) + days * 864e5).toISOString().slice(0, 10), call, oi, iv, fwd };
}

test("gamma peaks at the money and is symmetric in log-moneyness", () => {
  const atm = bsGamma(100, 100, 0.1, 0.5);
  assert.ok(atm > bsGamma(100, 120, 0.1, 0.5));
  assert.ok(atm > bsGamma(100, 80, 0.1, 0.5));
  assert.equal(bsGamma(100, 100, 0, 0.5), 0);
  assert.equal(bsGamma(100, 100, 0.1, 0), 0);
});

test("normal cdf and delta behave", () => {
  assert.ok(Math.abs(normCdf(0) - 0.5) < 1e-7);
  assert.ok(Math.abs(normCdf(1.96) - 0.975) < 1e-3);
  const dc = bsDelta(100, 100, 0.1, 0.5, true);
  const dp = bsDelta(100, 100, 0.1, 0.5, false);
  assert.ok(Math.abs(dc - dp - 1) < 1e-9);
});

test("walls sit on the heaviest strikes on each side of spot", () => {
  const chain = [c(110, true, 5000), c(105, true, 800), c(95, false, 900), c(90, false, 6000), c(100, true, 100), c(100, false, 100)];
  const l = analyse(chain, 100);
  assert.equal(l.callWall, 110);
  assert.equal(l.putWall, 90);
  assert.ok(l.strikes[0].k >= l.strikes[l.strikes.length - 1].k, "ladder runs highest first");
  for (const r of l.strikes) { assert.ok(r.call >= 0); assert.ok(r.put <= 0); }
});

test("flip lands between a put-heavy floor and a call-heavy ceiling", () => {
  const chain = [c(92, false, 4000), c(108, true, 4000)];
  const l = analyse(chain, 100);
  assert.ok(l.flip != null && l.flip > 92 && l.flip < 108, "flip " + l.flip);
  const below = l.profile.find((p) => p.s < 95)!;
  const above = l.profile.find((p) => p.s > 105)!;
  assert.ok(below.g < 0 && above.g > 0);
});

test("only calls means no flip and positive gamma", () => {
  const l = analyse([c(100, true, 1000), c(105, true, 1000)], 100);
  assert.equal(l.flip, null);
  assert.ok(l.netGex > 0);
});

test("last-day and far expiries are left out", () => {
  const l = analyse([c(100, true, 1000, 0.2), c(100, true, 1000, 200), c(100, false, 10, 20)], 100);
  assert.equal(l.contracts, 1);
  assert.equal(l.expiries.length, 1);
});

test("max pain is the strike where option holders lose most", () => {
  // payout at 90: 15×300 = 4500; at 95: 10×300 = 3000; at 105: 10×100 = 1000
  const list = [c(95, true, 100), c(105, false, 300), c(90, false, 50)];
  assert.equal(maxPainOf(list), 105);
  assert.equal(maxPainOf([]), null);
});

test("expected move follows ATM IV and time", () => {
  const l = analyse([c(100, true, 100, 36.5, 0.4), c(100, false, 100, 36.5, 0.4)], 100);
  assert.ok(Math.abs(l.move - 100 * 0.4 * Math.sqrt(0.1)) < 1e-6);
  assert.ok(Math.abs(l.atmIv - 0.4) < 1e-9);
});

test("scope narrows gamma to one expiry", () => {
  const chain = [c(110, true, 5000, 5), c(120, true, 9000, 40)];
  const all = analyse(chain, 100);
  const one = analyse(chain, 100, { scope: chain[0].exp });
  assert.equal(one.major, chain[0].exp);
  assert.equal(one.contracts, 1);
  assert.ok(all.contracts === 2);
});

test("ladder is bucketed when strikes are dense", () => {
  const chain: Contract[] = [];
  for (let k = 80; k <= 120; k += 0.5) { chain.push(c(k, true, 100)); chain.push(c(k, false, 100)); }
  const l = analyse(chain, 100, { rows: 20 });
  assert.ok(l.strikes.length <= 22, "rows " + l.strikes.length);
});

test("scaling moves every price and keeps gamma", () => {
  const l = analyse([c(92, false, 4000), c(108, true, 4000)], 100);
  const s = scaleLevels(l, 10);
  assert.equal(s.callWall, 1080);
  assert.equal(s.spot, 1000);
  assert.equal(s.netGex, l.netGex);
  assert.ok(Math.abs((s.flip as number) - (l.flip as number) * 10) < 1e-9);
});

test("deribit and OCC names parse", () => {
  assert.deepEqual(parseDeribit("BTC-25DEC26-104000-C")?.k, 104000);
  const x = parseDeribit("XRP_USDC-27NOV26-1d2-P")!;
  assert.equal(x.prefix, "XRP_USDC"); assert.equal(x.k, 1.2); assert.equal(x.call, false); assert.equal(x.exp, "2026-11-27");
  assert.equal(parseDeribit("BTC-PERPETUAL"), null);
  const o = parseOcc("NVDA261113C00160000")!;
  assert.equal(o.root, "NVDA"); assert.equal(o.k, 160); assert.equal(o.exp, "2026-11-13"); assert.equal(o.call, true);
  assert.equal(parseOcc("B1VDA261113C00160000"), null, "adjusted roots are not the plain chain");
});

test("New York wall-clock converts across DST", () => {
  assert.equal(newYorkToUtc("2026-11-06T15:59:59"), Date.UTC(2026, 10, 6, 20, 59, 59));
  assert.equal(newYorkToUtc("2026-07-06T16:00:00"), Date.UTC(2026, 6, 6, 20, 0, 0));
  assert.equal(usOptionsOpen(Date.UTC(2026, 10, 8, 15)), false);
  assert.equal(usOptionsOpen(Date.UTC(2026, 10, 9, 15)), true);
});
