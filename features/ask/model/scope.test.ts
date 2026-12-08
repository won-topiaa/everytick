import { test } from "node:test";
import assert from "node:assert/strict";
import { subjectForMint } from "./scope.ts";

const stock = { mint: "stock", symbol: "NVDAx", company: "NVIDIA", ticker: "NVDA", issuer: "xStocks", sector: "AI & Semis" };
test("Ask resolves stock and alternative issuer metadata from the verified list", () => {
  const alt = { ...stock, mint: "alternate", symbol: "NVDAon", issuer: "Ondo" };
  assert.equal(subjectForMint("stock", [{ ...stock, alt: [alt] }], [])?.ticker, "NVDA");
  assert.equal(subjectForMint("alternate", [{ ...stock, alt: [alt] }], [])?.issuer, "Ondo");
});
test("Ask accepts only listed Pre-IPO companies and rejects memes and unknown mints", () => {
  const list = [{ mint: "private", symbol: "OPENAI", company: "OpenAI" }];
  assert.equal(subjectForMint("private", [stock], list)?.assetClass, "preipo");
  assert.equal(subjectForMint("meme", [stock], list), null);
  assert.equal(subjectForMint("fake-NVDA", [stock], list), null);
});
