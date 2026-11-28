import { test } from "node:test";
import assert from "node:assert/strict";
import { collateralBreakdown, collateralShort, parseAccount } from "./account.ts";

/**
 * The owner's wallet 6PCX…Bgue as the live server answered on 19 Nov 2026, 01:45 KST. The screen said $29.74; the
 * wallet held more than $40: the SOL it had posted was added at what Phoenix counts it for (80%), and what its
 * four shorts had made was not added at all.
 */
const markets = [
  { symbol: "SOL", mark: 72.43, baseLotsDecimals: 2, dp: 2, tick: 0.01, maxLeverage: 25 },
  { symbol: "XRP", mark: 0.964, baseLotsDecimals: 2, dp: 4, tick: 0.0001, maxLeverage: 15 },
  { symbol: "WLD", mark: 0.25736, baseLotsDecimals: 0, dp: 5, tick: 0.00001, maxLeverage: 10 },
  { symbol: "ADA", mark: 0.14999, baseLotsDecimals: 0, dp: 5, tick: 0.00001, maxLeverage: 10 },
  { symbol: "SUI", mark: 0.70574, baseLotsDecimals: 0, dp: 5, tick: 0.00001, maxLeverage: 10 },
] as never[];
const payload = (over: Record<string, unknown> = {}) => ({
  open: true, exists: true, spotUsd: 26.75, spotWorthUsd: 33.44,
  state: { snapshot: { subaccounts: [
    { subaccountIndex: 0, collateral: "121714", spotCollaterals: [{ symbol: "SOL", balance: "461700000", decimals: 9 }], orders: [], positions: [
      { symbol: "XRP", basePositionLots: "-4897", entryPriceUsd: "0.9771319175" },
      { symbol: "WLD", basePositionLots: "-183", entryPriceUsd: "0.2650145902" },
      { symbol: "ADA", basePositionLots: "-424", entryPriceUsd: "0.1528817453" },
      { symbol: "SUI", basePositionLots: "-40", entryPriceUsd: "0.7254" },
    ] },
    { subaccountIndex: 1, collateral: "0", positions: [], orders: [] },
  ] } },
  ...over,
});
const near = (a: number | null, b: number, by = 0.01) => assert.ok(a != null && Math.abs(a - b) <= by, a + " is not " + b);

test("what an account is worth: USDC, the SOL posted at its price, and what the positions have made", () => {
  const a = parseAccount(payload(), markets);
  near(a.usdc, 0.12);
  near(a.sol.posted, 0.4617, 1e-6);
  near(a.sol.worth, 0.4617 * 72.43);
  near(a.pnl, 4.06, 0.02);
  near(a.worth, 0.12 + 33.44 + 4.06, 0.03);
  assert.ok(a.worth! > 37, "the screen's total is built from this, not from the margin figure");
});

test("what an order can be sized from stays the margin figure: the SOL at what Phoenix counts it for", () => {
  const a = parseAccount(payload(), markets);
  near(a.collateral, 0.12 + 26.75);
  near(a.sol.counted, 26.75);
  assert.ok(a.collateral! < a.worth!);
});

test("without the markets on the screen the server's price for the SOL is used; with neither, what it is counted for", () => {
  near(parseAccount(payload(), []).sol.worth, 33.44);
  near(parseAccount(payload({ spotWorthUsd: undefined }), []).sol.worth, 26.75);
  // the margin parameters could not be read (spotUsd null): the SOL is still the trader's
  const a = parseAccount(payload({ spotUsd: null }), markets);
  near(a.collateral, 0.12); near(a.sol.worth, 33.44, 0.01);
});

test("an isolated position's own margin is part of what the account is worth; no account is worth nothing known", () => {
  const p = payload();
  (p.state.snapshot.subaccounts[1] as { collateral: string }).collateral = "15000000";
  near(parseAccount(p, markets).worth, 0.12 + 33.44 + 4.06 + 15, 0.03);
  assert.equal(parseAccount({ open: false, state: { snapshot: { subaccounts: [] } } }, markets).worth, null);
  const flat = parseAccount({ open: true, state: { snapshot: { subaccounts: [{ subaccountIndex: 0, collateral: "5000000", positions: [], orders: [] }] } } }, markets);
  assert.equal(flat.worth, 5); assert.equal(flat.collateral, 5); assert.equal(flat.sol.posted, 0);
});

/**
 * The same account as Phoenix's own screen showed it at 01:46 KST (owner's screenshot): account $37.30, available
 * to trade $13.51, and for each position its value, margin, gain and the gain's share of its margin.
 */
test("a positions table's figures are Phoenix's own, to the cent", () => {
  const at = [
    { symbol: "SOL", mark: 72.65, baseLotsDecimals: 2, dp: 2, tick: 0.01, maxLeverage: 25 },
    { symbol: "XRP", mark: 0.967, baseLotsDecimals: 2, dp: 3, tick: 0.001, maxLeverage: 15 },
    { symbol: "WLD", mark: 0.25803, baseLotsDecimals: 0, dp: 5, tick: 0.00001, maxLeverage: 10 },
    { symbol: "ADA", mark: 0.15025, baseLotsDecimals: 0, dp: 5, tick: 0.00001, maxLeverage: 10 },
    { symbol: "SUI", mark: 0.7065, baseLotsDecimals: 0, dp: 5, tick: 0.00001, maxLeverage: 10 },
  ] as never[];
  const a = parseAccount(payload({ spotUsd: 0.4617 * 72.65 * 0.8, spotWorthUsd: 0.4617 * 72.65 }), at);
  const of = (s: string) => a.positions.find((p) => p.symbol === s)!;
  // Market, Position Value, uPnL, uPnL %, Margin as Phoenix listed them
  for (const [sym, value, pnl, pct, margin] of [["ADA", 63.71, 1.12, 17.2, 6.37], ["XRP", 47.35, 0.49, 15.35, 3.16], ["WLD", 47.22, 1.28, 26.34, 4.72]] as [string, number, number, number, number][]) {
    const p = of(sym);
    near(p.value, value, 0.01); near(p.pnl, pnl, 0.01); near(p.pnlPct! * 100, pct, 0.3); near(p.held, margin, 0.01);   // (0.3: the screen's marks are rounded to three or five places)
  }
  near(of("ADA").lev, 2.1, 0.05);
  near(a.worth, 37.3, 0.05);
  near(a.available, 13.51, 0.06);
  near(a.exposure, 63.71 + 47.35 + 47.22 + 40 * 0.7065, 0.02);
  assert.ok(a.available! < a.collateral!, "what is available is less than the margin figure once positions hold some of it");
});

test("available never goes below nothing, and an isolated position holds its own margin, not the cross account's", () => {
  const p = payload();
  (p.state.snapshot.subaccounts[0] as { collateral: string }).collateral = "0";
  assert.equal(parseAccount({ ...p, spotUsd: 5 }, markets).available, 0);
  const iso = payload();
  (iso.state.snapshot.subaccounts[1] as { collateral: string; positions: unknown[] }).collateral = "15000000";
  (iso.state.snapshot.subaccounts[1] as { positions: unknown[] }).positions = [{ symbol: "SOL", basePositionLots: "100", entryPriceUsd: "70" }];
  const a = parseAccount(iso, markets), sol = a.positions.find((x) => x.symbol === "SOL")!;
  assert.equal(sol.isolated, true); assert.equal(sol.held, 15);
  near(sol.lev, 72.43 / (15 + 2.43), 0.01);
  near(sol.pnlPct, 2.43 / 15, 1e-6);
  near(a.used, parseAccount(payload(), markets).used!, 1e-9);
});

test("rows keep their place: the same account read twice, listed in another order by the venue, is the same table", () => {
  // the venue's list of an account's positions changes order between reads (SOL over ETH, then ETH over SOL, the
  // same account on two screens, 19 Nov 2026): the row a hand is going to must still be that row
  const one = parseAccount(payload() as never, markets);
  const p = payload() as any; p.state.snapshot.subaccounts[0].positions.reverse();
  const two = parseAccount(p as never, markets);
  assert.deepEqual(two.positions.map((x) => x.symbol), one.positions.map((x) => x.symbol));
  assert.deepEqual(one.positions.map((x) => x.symbol), ["ADA", "SUI", "WLD", "XRP"]);
  // cross positions first (they share one margin), isolated after, each by name
  const iso = payload() as any;
  iso.state.snapshot.subaccounts[1] = { subaccountIndex: 1, collateral: "5000000", orders: [], positions: [{ symbol: "ADA", basePositionLots: "100", entryPriceUsd: "0.15" }] };
  const three = parseAccount(iso as never, markets);
  assert.deepEqual(three.positions.map((x) => x.symbol + (x.isolated ? " isolated" : "")), ["ADA", "SUI", "WLD", "XRP", "ADA isolated"]);
});

test("non-SOL collateral counts at its margin value and its full portfolio value", () => {
  const payload = { state: { snapshot: { subaccounts: [{ subaccountIndex: 0, collateral: "1000000", positions: [], orders: [],
    spotCollaterals: [{ symbol: "cbBTC", balance: "100000", decimals: 8 }] }] } }, spotUsd: 48, spotWorthUsd: 60 };
  const account = parseAccount(payload, []);
  assert.equal(account.worth, 61);
  assert.equal(account.available, 49);
  assert.equal(parseAccount({ ...payload, spotUsd: null, spotWorthUsd: null }, []).available, null);
  assert.equal(collateralBreakdown(account), "1.00 USDC · 0.001 cbBTC ($60.00)");
  assert.equal(collateralShort(account), "1.00 USDC · 0.001 cbBTC");
});

test("collateralBreakdown names SOL-only, USDC-only, and mixed Phoenix collateral cleanly", () => {
  const solOnly = parseAccount({
    open: true, spotUsd: 13.69, spotWorthUsd: 17.12,
    state: { snapshot: { subaccounts: [{ subaccountIndex: 0, collateral: "0", spotCollaterals: [{ symbol: "SOL", balance: "252600000", decimals: 9 }], positions: [], orders: [] }] } },
  }, []);
  assert.equal(collateralBreakdown(solOnly), "0.2526 SOL ($17.12)");
  assert.equal(collateralShort(solOnly), "0.2526 SOL");
  const usdcOnly = parseAccount({
    open: true,
    state: { snapshot: { subaccounts: [{ subaccountIndex: 0, collateral: "50000000", positions: [], orders: [] }] } },
  }, []);
  assert.equal(collateralBreakdown(usdcOnly), "50.00 USDC");
  assert.equal(collateralShort(usdcOnly), "50.00 USDC");
});

test("parseAccount skips unscaled positions when neither markets nor payload.decimals provide baseLotsDecimals", () => {
  const unscaled = parseAccount({
    open: true,
    state: { snapshot: { subaccounts: [{ subaccountIndex: 0, collateral: "375525023030", positions: [{ symbol: "BTC", basePositionLots: "-52821", entryPriceUsd: "73437" }], orders: [] }] } },
  }, []);
  assert.equal(unscaled.positions.length, 0);
  const withDec = parseAccount({
    open: true,
    decimals: { BTC: 4 },
    state: { snapshot: { subaccounts: [{ subaccountIndex: 0, collateral: "375525023030", positions: [{ symbol: "BTC", basePositionLots: "-52821", entryPriceUsd: "73437" }], orders: [] }] } },
  }, []);
  assert.equal(withDec.positions.length, 1);
  assert.equal(withDec.positions[0].size, -5.2821);
});

test("resting cross limit orders deduct initial margin from available, while offsetting limit orders do not double-count", () => {
  const mkts = [{ symbol: "SOL", mark: 100, baseLotsDecimals: 2, dp: 2, tick: 0.01, maxLeverage: 25 }] as never[];
  // Flat account with $20 USDC and a resting 2 SOL bid @ $100 (holds $200 / 25 = $8 margin -> $12 available)
  const restingOpen = parseAccount({
    open: true,
    state: {
      snapshot: {
        subaccounts: [{
          subaccountIndex: 0,
          collateral: "20000000",
          positions: [],
          orders: [{
            symbol: "SOL",
            orders: [{ side: "Bid", priceUsd: "100", sizeRemainingLots: "200", initialSizeLots: "200", orderSequenceNumber: "1" }],
          }],
        }],
      },
    },
  }, mkts);
  near(restingOpen.available, 12, 0.01);

  // Existing +2 SOL long ($8 held) with a resting 2 SOL sell @ $105 (reduces position -> $0 extra margin held!)
  const restingClose = parseAccount({
    open: true,
    state: {
      snapshot: {
        subaccounts: [{
          subaccountIndex: 0,
          collateral: "20000000",
          positions: [{ symbol: "SOL", basePositionLots: "200", entryPriceUsd: "100" }],
          orders: [{
            symbol: "SOL",
            orders: [{ side: "Ask", priceUsd: "105", sizeRemainingLots: "200", initialSizeLots: "200", orderSequenceNumber: "2" }],
          }],
        }],
      },
    },
  }, mkts);
  near(restingClose.available, 12, 0.01);
});
