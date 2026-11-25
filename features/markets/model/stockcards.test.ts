import { test } from "node:test";
import assert from "node:assert/strict";
import { lead, listedCard, preIpoCards } from "./stockcards.ts";

const nvda = { symbol: "NVDA", name: "NVIDIA", category: "Stocks", mark: 160, change: -0.07, volume: 1_800_000, openInterest: 6000, maxLeverage: 20, earnings: "Earnings Nov 17" };

test("a company with a share leads with the share and still offers the perp", () => {
  const c = listedCard(nvda, { mint: "XsMint", symbol: "NVDAx", price: 161.2, change24h: -6.5, vol24h: 90_000, liquidity: 400_000 });
  assert.equal(c.lead, "spot");
  assert.deepEqual(lead(c), { price: 161.2, change: -0.065, volume: 90_000, href: "/os?token=XsMint" });
  assert.equal(c.perp?.href, "/os?market=NVDA"); assert.equal(c.perp?.maxLeverage, 20); assert.equal(c.perp?.openInterestUsd, 960_000);
  assert.equal(c.earnings, "Earnings Nov 17");
});

test("a company with no share is a perp card and says so", () => {
  const c = listedCard(nvda, null);
  assert.equal(c.lead, "perp"); assert.equal(c.spot, null);
  assert.deepEqual(lead(c), { price: 160, change: -0.07, volume: 1_800_000, href: "/os?market=NVDA" });
});

test("pre-IPO cards omit legacy tokens and perps and join current listings by ticker or company", () => {
  const tokens = [
    { mint: "A", symbol: "ANTHROPIC", company: "Anthropic", price: 87, change24h: 1.5, volume24h: 1_200_000, liquidity: 1_000_000 },
    { mint: "S", symbol: "SPACEX", company: "SpaceX", price: 110, change24h: -3.7, volume24h: 3900, liquidity: 37_000 },
    { mint: "O", symbol: "OPENAI", company: "OpenAI", price: 1150, change24h: 3, volume24h: 440_000, liquidity: 730_000 },
  ];
  const perps = [{ symbol: "SPCX", name: "SpaceX", mark: 139, maxLeverage: 15 }, { symbol: "ANTHROPIC", name: "Anthropic", mark: 88, maxLeverage: 10 }, { symbol: "STRIPE", name: "Stripe", mark: 40, maxLeverage: 5 }];
  const cards = preIpoCards(tokens, perps);
  assert.deepEqual(cards.map((c) => [c.ticker, c.spot?.mint || null, c.perp?.symbol || null, c.lead]), [
    ["SPACEX", "S", "SPCX", "spot"], ["OPENAI", "O", null, "spot"], ["STRIPE", null, "STRIPE", "perp"],
  ]);
  assert.ok(cards.every((c) => c.preIpo));
});

test("missing figures stay missing instead of becoming zero prices", () => {
  const c = listedCard({ symbol: "X" }, { mint: "M" });
  assert.equal(c.spot?.price, null); assert.equal(c.spot?.change, null); assert.equal(c.perp?.price, null); assert.equal(c.perp?.maxLeverage, 1);
});

test("every share with a pool is put in: a listed company gains its share, the rest get a card in their sector", async () => {
  const { withShares } = await import("./stockcards.ts");
  const groups = [{ name: "AI & Semis", cards: [listedCard(nvda, null)] }, { name: "Indexes & bonds", cards: [listedCard({ symbol: "SPY", name: "S&P 500" }, { mint: "SpyMint", symbol: "SPYx", price: 600 })] }];
  const sh = (ticker: string, sector: string, o: Record<string, unknown> = {}) => ({ mint: ticker + "Mint", symbol: ticker + "x", ticker, company: ticker + " Inc", sector, price: 10, change24h: 0.01, volume24h: 5, liquidity: 1e5, ...o });
  const out = withShares(groups, [sh("NVDA", "AI & Semis", { price: 161 }), sh("KO", "Consumer"), sh("IVV", "Index funds"), sh("XOM", "Energy & materials"), sh("SPY", "Index funds", { mint: "Other" })]);
  assert.deepEqual(out.map((g) => g.name + ":" + g.cards.map((c) => c.ticker).join(",")), ["AI & Semis:NVDA", "Indexes & bonds:SPY,IVV", "Health & consumer:KO", "Energy & materials:XOM"]);
  const n = out[0].cards[0];
  assert.equal(n.lead, "spot"); assert.equal(n.spot?.mint, "NVDAMint"); assert.equal(n.spot?.change, 0.01); assert.equal(n.perp?.symbol, "NVDA");
  assert.equal(out[1].cards[0].spot?.mint, "SpyMint");                 // a share the company already had is kept
  assert.equal(out[2].cards[0].perp, null); assert.equal(out[2].cards[0].name, "KO Inc");
  assert.equal(groups[0].cards[0].spot, null);                          // the groups given are not changed
});
