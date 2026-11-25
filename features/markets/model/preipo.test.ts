import test from "node:test";
import assert from "node:assert/strict";
import { CARDS_MINT, pickCards, pickPreIpo } from "./preipo.ts";

const legacy = { id: "Pren1FvFX6J3E4kXhJuCiAD5aDmGEb7qJRncwA8Lkhw", name: "Anthropic PreStocks", symbol: "ANTHROPIC", isVerified: true, tags: ["prestocks", "verified", "stocks"], usdPrice: 87.5, liquidity: 1_027_428, stats24h: { priceChange: -1.2, buyVolume: 1000, sellVolume: 500 }, holderCount: 4000 };
const real = { ...legacy, id: "PreweJYECqtQwBtpxHL171nL2K6umo692gTm7Q3rpgF", symbol: "OPENAI", name: "OpenAI PreStocks" };
const copy = { id: "ANtDTKfNurkxBFTMzwGxSny4w5nAAjp6n3yDionLpump", name: "OpenAI PreStocks", symbol: "OPENAI", isVerified: null, tags: ["unknown"], usdPrice: 0.000003, liquidity: 3206 };
test("a copy with the same name and symbol never gets on the list", () => {
  const out = pickPreIpo([copy, real, legacy, { ...legacy, symbol: "OLD" }, { ...copy, isVerified: true }, { ...real, id: "x", tags: ["verified", "stocks"] }]);
  assert.deepEqual(out.map((t) => t.mint), [real.id]);
  assert.equal(out[0].company, "OpenAI");
  assert.equal(out[0].volume24h, 1500);
  assert.equal(out[0].change24h, -1.2);
});
test("a real token with almost no market is left out, and the rest are ordered by depth", () => {
  const thin = { ...real, id: "PreC1KtJ1sBPPqaeeqL6Qb15GTLCYVvyYEwxhdfTwfx", symbol: "XAI", name: "xAI PreStocks", liquidity: 177 };
  const mid = { ...real, id: "other-mint", symbol: "ANDURIL", name: "Anduril PreStocks", liquidity: 720_185 };
  assert.deepEqual(pickPreIpo([thin, mid, real]).map((t) => t.symbol), ["OPENAI", "ANDURIL"]);
});
test("the cards token is matched by its mint, not its name", () => {
  assert.equal(pickCards([{ id: "FakeCARDS1111111111111111111111111111111111", name: "Collector Crypt", symbol: "CARDS", isVerified: true }]), null);
  assert.equal(pickCards([{ id: CARDS_MINT, name: "Collector Crypt", symbol: "CARDS", isVerified: true, usdPrice: 0.2 }])?.price, 0.2);
  assert.equal(pickCards([{ id: CARDS_MINT, isVerified: false }]), null);
});
