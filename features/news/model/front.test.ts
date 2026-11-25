import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFront, marketsIn, sameStory, topicOf } from "./front.ts";

const H = 3600_000, now = 1_800_000_000_000;
const it = (title: string, source: string, hoursAgo: number, image: string | null = "/i") => ({ title, source, time: now - hoursAgo * H, url: "https://x/" + encodeURIComponent(title) + source, image });

test("a subject is read from the title", () => {
  assert.equal(topicOf("Former Robinhood Engineer Pleads Guilty to Crypto Insider Trading Scheme"), "Policy");
  assert.equal(topicOf("Solana Bets Big on Tokenized Stocks"), "Solana");
  assert.equal(topicOf("Bitcoin drops 2.5% as traders wait"), "Bitcoin");
  assert.equal(topicOf("Binance Hack Wallets Move $137 Million"), "DeFi");
  assert.equal(topicOf("A quiet day"), "More");
});

test("one story told twice is one entry, heavier; neighbours stay apart", () => {
  assert.ok(sameStory("Binance Hack Wallets Move $137 Million in Ethereum After Two Weeks", "Binance hack wallets move $137 million in ETH after two weeks of silence"));
  assert.ok(!sameStory("Bitcoin drops 2.5% as Nvidia stock risks new lows", "Ethereum drops 3% as ETF flows turn negative again"));
  const f = buildFront([
    it("Binance Hack Wallets Move $137 Million in Ethereum After Two Weeks", "Decrypt", 2),
    it("Binance hack wallets move $137 million in ETH after two weeks of silence", "CoinDesk", 1.5),
    it("Bitcoin drops 2.5% as Nvidia stock risks new lows", "Cointelegraph", 0.5),
    it("CFTC greenlights perps in the US", "The Block", 3, null),
    it("An old story about Solana fees", "DL News", 40),
  ], [{ symbol: "BTC", name: "Bitcoin" }, { symbol: "NVDA", name: "NVIDIA" }, { symbol: "SOL", name: "Solana" }], now);
  assert.match(f.lead!.title, /Binance/i); assert.equal(f.lead!.also.length, 1);
  assert.equal(f.top.length, 2);
  assert.deepEqual(f.top.find((s) => /Bitcoin drops/.test(s.title))!.markets, ["BTC", "NVDA"]);
  assert.ok(!f.sections.some((s) => s.stories.some((x) => /old story/.test(x.title))));   // past a day and a half: gone
});

test("markets are named by ticker as a word or by name, never inside another word", () => {
  const m = [{ symbol: "SOL", name: "Solana" }, { symbol: "ETH", name: "Ethereum" }, { symbol: "OP", name: "Optimism" }];
  assert.deepEqual(marketsIn("Solana and $ETH climb", m), ["SOL", "ETH"]);
  assert.deepEqual(marketsIn("Method to resolve stops", m), []);      // "ETH" inside "Method", "OP" too short as a ticker
});
