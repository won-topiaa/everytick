import test from "node:test";
import assert from "node:assert/strict";
import { latestPoint, llamaByMint, tokenRatios, ttm, valuation, yoy, type Fact } from "./research.ts";

const q = (start: string, end: string, val: number, filed = end): Fact => ({ start, end, val, filed });
const NOW = Date.parse("2026-11-10");

test("ttm: four straight quarters; Q4 is the year minus its three quarters", () => {
  // fiscal year Feb–Jan: Q1–Q3 reported, then the full year, then Q1–Q3 of the next year
  const facts = [
    q("2025-02-01", "2025-04-30", 1), q("2025-05-01", "2025-07-31", 2), q("2025-08-01", "2025-10-31", 3),
    q("2025-02-01", "2026-01-31", 10),                                   // so Q4 = 10 - 6 = 4
    q("2026-02-01", "2026-04-30", 5), q("2026-05-01", "2026-07-31", 6),
    q("2025-02-01", "2025-07-31", 3),                                    // a six-month cumulative figure: ignored
  ];
  const r = ttm(facts, NOW)!;
  assert.equal(r.value, 3 + 4 + 5 + 6);
  assert.equal(r.asOf, "2026-07-31");
  assert.deepEqual(r.quarters.map((x) => x.val), [3, 4, 5, 6]);
});

test("ttm: a restated period takes the later filing; gaps and stale data give nothing", () => {
  const base = [q("2025-10-01", "2025-12-31", 10), q("2026-01-01", "2026-03-31", 10), q("2026-04-01", "2026-06-30", 10), q("2026-07-01", "2026-09-30", 10)];
  assert.equal(ttm(base, NOW)!.value, 40);
  // a 10-for-1 split: the comparative quarter is restated in a later filing
  assert.equal(ttm([...base, q("2025-10-01", "2025-12-31", 1, "2026-11-01")], NOW)!.value, 31);
  assert.equal(ttm(base.slice(1), NOW), null);                                                    // only three quarters
  assert.equal(ttm([base[0], base[1], base[3], q("2025-07-01", "2025-09-30", 10)], NOW), null);   // one quarter missing in the middle
  assert.equal(ttm(base, Date.parse("2028-01-01")), null);                                        // nothing reported for over a year
});

test("valuation, year-over-year growth and the latest share count", () => {
  assert.deepEqual(valuation({ epsTtm: 4, revenueTtm: 1000, netIncomeTtm: 250, shares: 50 }, 100), { marketCap: 5000, pe: 25, ps: 5, margin: 0.25 });
  assert.equal(valuation({ epsTtm: -1, revenueTtm: null, netIncomeTtm: null, shares: null }, 100).pe, null);     // no P/E on a loss
  assert.equal(valuation({ epsTtm: 4, revenueTtm: 1, netIncomeTtm: 1, shares: 1 }, null).marketCap, null);
  const rev = [q("2025-07-01", "2025-09-30", 100), q("2026-04-01", "2026-06-30", 130), q("2026-07-01", "2026-09-30", 150)];
  assert.equal(yoy(rev)!.toFixed(2), "0.50");
  assert.equal(yoy(rev.slice(1)), null);
  assert.deepEqual(latestPoint([{ end: "2026-05-01", val: 10, filed: "2026-05-20" }, { end: "2026-08-01", val: 12, filed: "2026-08-20" }, { end: "2026-08-01", val: 0, filed: "2026-09-01" }]), { value: 12, asOf: "2026-08-01" });
});

test("llamaByMint: products under one token are summed; the match is the registered mint, not the ticker", () => {
  const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
  const protocols = [
    { name: "Jupiter Lend", slug: "jupiter-lend", symbol: "JUP", address: "solana:" + JUP, tvl: 800, category: "Lending", parentProtocol: "parent#jupiter", url: "https://jup.ag/?ref=x" },
    { name: "Jupiter Perpetual Exchange", slug: "jupiter-perpetual-exchange", symbol: "JUP", address: "solana:" + JUP, tvl: 1200, category: "Derivatives", parentProtocol: "parent#jupiter", url: "https://jup.ag" },
    { name: "Fake Jupiter", slug: "fake", symbol: "JUP", address: "ethereum:0xabc", tvl: 5 },
    { name: "No Address", slug: "none", symbol: "JUP", address: null, tvl: 5 },
    { name: "Bad", slug: "bad", symbol: "X", address: "solana:not a mint", tvl: 5 },
  ];
  const fees = [{ slug: "jupiter-lend", total30d: 30, total24h: 1 }, { slug: "jupiter-perpetual-exchange", total30d: 300, total24h: null }, { slug: "fake", total30d: 9e9 }];
  const m = llamaByMint(protocols, fees, [{ slug: "jupiter-perpetual-exchange", total30d: 75 }]);
  assert.equal(m.size, 1);
  const j = m.get(JUP)!;
  assert.deepEqual([j.name, j.tvl, j.fees30d, j.revenue30d, j.fees24h, j.url], ["Jupiter", 2000, 330, 75, 1, "https://jup.ag"]);
  assert.deepEqual(j.products.map((p) => p.name), ["Jupiter Perpetual Exchange", "Jupiter Lend"]);
  const r = tokenRatios({ mcap: 1000, fdv: 4000, circSupply: null, totalSupply: null, liquidity: 50, protocol: j });
  assert.equal(r.floatPct, 25); assert.equal(r.liqToMcap, 0.05); assert.equal(r.mcapToTvl, 0.5);
  assert.equal(r.priceToFees!.toFixed(3), (1000 / (330 * 365 / 30)).toFixed(3));
  assert.equal(tokenRatios({ mcap: 1000, fdv: 4000, circSupply: 30, totalSupply: 100, liquidity: null, protocol: null }).floatPct, 30);
});
