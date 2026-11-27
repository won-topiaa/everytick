import { test } from "node:test";
import assert from "node:assert/strict";
import { cents, chance, countdown, errorText, estimate, multiplier, refuseOrder, regionBlocked, roiPct, shapeEvent, shapePosition, spreadCents, usd } from "./predict.ts";

// trimmed from GET /events?filter=trending&includeMarkets=true, 17 Nov 2026
const EVENT = {
  eventId: "POLY-1353337", isActive: true, isLive: false, category: "tech",
  metadata: { title: "Next CEO of NVIDIA?", closeTime: "2029-01-01T04:59:00Z" }, volumeUsd: "4064432000000", volume24hr: "1051428000000",
  markets: [
    { marketId: "POLY-1", title: "Rene Haas", status: "open", closeTime: 1861937940, pricing: { buyYesPriceUsd: 250000, sellYesPriceUsd: 249000, sellNoPriceUsd: 750000, buyNoPriceUsd: 751000, volume: 220782 } },
    { marketId: "POLY-2", title: "Jensen stays", status: "open", pricing: { buyYesPriceUsd: 610000, sellYesPriceUsd: 600000, sellNoPriceUsd: 390000, buyNoPriceUsd: 400000, volume: 1 } },
    { marketId: "POLY-3", title: "Closed one", status: "closed", pricing: { buyYesPriceUsd: 10000, sellYesPriceUsd: 0, sellNoPriceUsd: 0, buyNoPriceUsd: 990000, volume: 1 } },
    { marketId: "POLY-4", title: "No price", status: "open", pricing: { buyYesPriceUsd: 0, sellYesPriceUsd: 0, sellNoPriceUsd: 0, buyNoPriceUsd: 0, volume: 0 } },
  ],
};

test("an event keeps its open, priced markets, most likely first, in dollars", () => {
  const e = shapeEvent(EVENT)!;
  assert.equal(e.title, "Next CEO of NVIDIA?");
  assert.equal(e.volume, 4_064_432);
  assert.deepEqual(e.markets.map((m) => m.id), ["POLY-2", "POLY-1"]);
  assert.equal(e.markets[1].yes, 0.25); assert.equal(e.markets[1].no, 0.751);
  assert.equal(e.markets[1].closes, 1861937940 * 1000);
  assert.equal(shapeEvent({ ...EVENT, markets: [EVENT.markets[2]] }), null);
  assert.equal(e.game, false);
});

test("a match keeps the venue's order and each side's logo", () => {
  const team = (name: string, abbreviation: string) => ({ name, abbreviation, imageUrl: "https://polymarket-upload.s3.us-east-2.amazonaws.com/NFL+Team+Logos/" + abbreviation.toUpperCase() + ".png" });
  const p = (y: number) => ({ buyYesPriceUsd: y, sellYesPriceUsd: y - 1000, buyNoPriceUsd: 1e6 - y + 1000, sellNoPriceUsd: 1e6 - y, volume: 1 });
  const e = shapeEvent({ eventId: "POLY-1265563", isLive: true, category: "sports", beginAt: 1794878100, metadata: { title: "Chargers vs. Ravens", league: "NFL 2026", imageUrl: "javascript:alert(1)" },
    markets: [{ marketId: "A", title: "Chargers", status: "open", sportsMarketType: "moneyline", team: team("Los Angeles Chargers", "lac"), pricing: p(320000) }, { marketId: "B", title: "Ravens", status: "open", sportsMarketType: "moneyline", team: team("Baltimore Ravens", "bal"), pricing: p(690000) }] })!;
  assert.ok(e.game);
  assert.deepEqual(e.markets.map((m) => m.team!.short), ["LAC", "BAL"]); // not re-sorted by price
  assert.match(e.markets[0].team!.logo!, /^https:\/\/polymarket-upload/);
  assert.equal(e.logo, null); // only https images are drawn
  assert.equal(e.starts, 1794878100 * 1000);
});

test("prices read as the market reads them", () => {
  assert.equal(usd("250000"), 0.25);
  assert.equal(cents(250000), "25¢"); assert.equal(cents(4000), "<1¢"); assert.equal(cents(996000), ">99¢"); assert.equal(cents(1000000), ">99¢");
  assert.equal(chance(0.613), "61%");
  assert.equal(chance(0.998), ">99%");
  assert.equal(chance(0.003), "<1%");
  assert.equal(chance(1), "100%");
  assert.equal(chance(0), "0%");
});

test("a buy: contracts at the price, $1 each if right", () => {
  assert.deepEqual(estimate(10, 0.25), { contracts: 40, payout: 40, gain: 30 });
  assert.equal(estimate(10, 1), null);
  assert.equal(estimate(0, 0.5), null);
});

test("an order is refused before the wallet with a reason", () => {
  const ok = { wallet: "W", spend: 10, price: 0.4, open: true };
  assert.equal(refuseOrder(ok), null);
  assert.match(refuseOrder({ ...ok, wallet: "" })!, /Connect/);
  assert.match(refuseOrder({ ...ok, spend: 4 })!, /\$5/);
  assert.match(refuseOrder({ ...ok, open: false })!, /closed/);
  assert.match(refuseOrder({ ...ok, price: 0 })!, /no price/);
});

test("a refusal for the region is told apart from other errors", () => {
  assert.ok(regionBlocked(451, ""));
  assert.ok(regionBlocked(403, '{"error":"Not available in your region"}'));
  assert.ok(regionBlocked(400, '{"message":"Trading is not available in your region"}'));
  assert.ok(!regionBlocked(403, '{"error":"Insufficient balance"}'));
  assert.ok(!regionBlocked(500, "region")); assert.ok(!regionBlocked(400, '{"message":"Invalid market"}'));
  assert.equal(errorText('{"error":{"message":"Amount too small"}}', "x"), "Amount too small.");
  assert.equal(errorText("<html>", "Could not build."), "Could not build.");
});

test("a position reads in dollars, with its claim", () => {
  const h = shapePosition({ pubkey: "P", marketId: "M", isYes: false, contractsDecimal: "12.5", totalCostUsd: "5000000", valueUsd: "6250000", pnlUsd: "1250000", avgPriceUsd: "400000", markPriceUsd: "500000", claimable: true, claimed: false, payoutUsd: "12500000", eventMetadata: { title: "Fed cut?" }, marketMetadata: { title: "December" } });
  assert.equal(h.title, "Fed cut? · December"); assert.equal(h.side, "No");
  assert.equal(h.contracts, 12.5); assert.equal(h.cost, 5); assert.equal(h.pnl, 1.25); assert.equal(h.payout, 12.5);
  assert.ok(h.claimable);
});

test("a market's history: Polymarket's points as they come, Kalshi's last trade or else the middle of bid and ask", async () => {
  const { fromPolymarket, fromKalshi, movePts } = await import("./predict.ts");
  assert.deepEqual(fromPolymarket({ history: [{ t: 1, p: 0.465 }, { t: 2, p: 0.105 }, { t: 3, p: 7 }] }), [{ t: 1, p: 0.465 }, { t: 2, p: 0.105 }]);
  assert.deepEqual(fromPolymarket(null), []);
  const k = fromKalshi({ candlesticks: [
    { end_period_ts: 100, price: { close_dollars: "0.9710" } },
    { end_period_ts: 160, price: { close_dollars: null }, yes_bid: { close_dollars: "0.40" }, yes_ask: { close_dollars: "0.44" } },
    { end_period_ts: 220, price: {}, yes_bid: { close_dollars: "0" }, yes_ask: { close_dollars: "0.5" } },
  ] });
  assert.equal(k.length, 2); assert.equal(k[0].p, 0.971); assert.ok(Math.abs(k[1].p - 0.42) < 1e-12);
  assert.equal(movePts([{ t: 0, p: 0.42 }, { t: 1, p: 0.55 }]), 13);
});

test("each market knows where its history is read", () => {
  const poly = shapeEvent({ ...EVENT, markets: [{ ...EVENT.markets[0], clobTokenIds: ["976953775905673374771641133902127122304877960747347753463106077472239970446", "8031"] }] })!;
  assert.deepEqual(poly.markets[0].history, { provider: "polymarket", token: "976953775905673374771641133902127122304877960747347753463106077472239970446" });
  const kal = shapeEvent({ eventId: "KXRATECUTCOUNT-26DEC31", metadata: { title: "Number of rate cuts in 2026?", series: "KXRATECUTCOUNT" }, markets: [{ marketId: "KXRATECUTCOUNT-26DEC31-T0", title: "Exactly 0 cuts", status: "open", pricing: { buyYesPriceUsd: 990000, buyNoPriceUsd: 20000, sellYesPriceUsd: 980000, sellNoPriceUsd: 10000, volume: 1 } }] })!;
  assert.deepEqual(kal.markets[0].history, { provider: "kalshi", series: "KXRATECUTCOUNT", ticker: "KXRATECUTCOUNT-26DEC31-T0" });
});

test("a game's side reads its own token's history, and the line ends at the price now", async () => {
  const { withNow } = await import("./predict.ts");
  const p = (y: number) => ({ buyYesPriceUsd: y, sellYesPriceUsd: y - 10000, buyNoPriceUsd: 1e6 - y + 10000, sellNoPriceUsd: 1e6 - y, volume: 1 });
  const team = (name: string) => ({ name, abbreviation: name.slice(0, 3) });
  const e = shapeEvent({ eventId: "POLY-5972110", metadata: { title: "Canucks vs. Utah" }, markets: [
    { marketId: "POLY-5972110-0", title: "Canucks", status: "open", outcomes: ["Canucks", "Utah"], clobTokenIds: ["7779455473980000", "7941820464320000"], team: team("Canucks"), pricing: p(680000) },
    { marketId: "POLY-5972110-1", title: "Utah", status: "open", outcomes: ["Canucks", "Utah"], clobTokenIds: ["7779455473980000", "7941820464320000"], team: team("Utah"), pricing: p(330000) },
  ] })!;
  assert.deepEqual(e.markets.map((m) => (m.history as { token: string }).token), ["7779455473980000", "7941820464320000"]);
  assert.deepEqual(withNow([{ t: 100, p: 0.305 }], 0.675, 200), [{ t: 100, p: 0.305 }, { t: 200, p: 0.675 }]);
  assert.deepEqual(withNow([{ t: 100, p: 0.305 }], 0, 200), [{ t: 100, p: 0.305 }]);
});

test("odds multiplier, ROI, spread and countdown format clearly for traders", () => {
  assert.equal(multiplier(0.4), "2.50×");
  assert.equal(multiplier(0.05), "20.0×");
  assert.equal(multiplier(0.005), "200×");
  assert.equal(multiplier(0), "—");
  assert.equal(roiPct(0.4), "+150%");
  assert.equal(roiPct(0.8), "+25%");
  assert.equal(spreadCents(0.62, 0.60), "2¢");
  assert.equal(spreadCents(0.605, 0.60), "0.5¢");
  assert.equal(countdown(1_000_000 + 90 * 60_000, 1_000_000), "1h 30m");
  assert.equal(countdown(1_000_000 + 5 * 86_400_000, 1_000_000), "5d 0h");
  assert.equal(countdown(900_000, 1_000_000), "Ended");
});

test("multi-outcome events cap nested markets to top 24 by probability", () => {
  const many = Array.from({ length: 40 }, (_, i) => ({
    marketId: "POLY-M" + i,
    title: "Candidate " + i,
    status: "open",
    pricing: { buyYesPriceUsd: (i + 1) * 10_000, sellYesPriceUsd: i * 10_000, buyNoPriceUsd: 900_000, sellNoPriceUsd: 890_000, volume: 10 },
  }));
  const shaped = shapeEvent({ ...EVENT, markets: many })!;
  assert.equal(shaped.markets.length, 24);
  assert.equal(shaped.markets[0].id, "POLY-M39");
});
