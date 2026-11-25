import { test } from "node:test";
import assert from "node:assert/strict";
import { byCompany, keepLabels, ruleSector, tradable, type CatalogRow } from "./catalog.ts";

test("sectors by rule where certain: the perps' map, and what a fund's name says", () => {
  assert.equal(ruleSector("ANT", "Anthropic"), "AI & Semis");
  assert.equal(ruleSector("NVDA", "NVIDIA"), "AI & Semis");
  assert.equal(ruleSector("SPY", "SPDR S&P 500 ETF"), "Index funds");
  assert.equal(ruleSector("TLT", "iShares 20+ Year Treasury Bond ETF"), "Bond funds");
  assert.equal(ruleSector("GLD", "SPDR Gold Trust"), "Commodity funds");
  assert.equal(ruleSector("XOM", "Exxon Mobil"), null);
});

test("Scout's labels are kept only when the ticker was asked and the label is on the list", () => {
  assert.deepEqual(keepLabels({ xom: "Energy & materials", JPM: "Banks", AAA: "Finance" }, ["XOM", "JPM"]), { XOM: "Energy & materials" });
  assert.deepEqual(keepLabels("nope", ["XOM"]), {});
});

test("one row a company: the deeper pool leads, the other issuer's share is the alternative", () => {
  const r = (issuer: string, liquidity: number, volume24h: number): CatalogRow => ({ mint: issuer, symbol: "NVDA" + issuer, ticker: "NVDA", company: "NVIDIA", issuer, sector: "AI & Semis", decimals: 8, multiplier: 1, paused: false, price: 155, change24h: 0, liquidity, volume24h, icon: null });
  const out = byCompany([r("x", 2e6, 5e5), r("on", 3e6, 1e5)]);
  assert.equal(out.length, 1); assert.equal(out[0].issuer, "on"); assert.equal(out[0].alt[0].issuer, "x");
});

test("tradable: only shares with money in a pool and not paused, the deepest first", () => {
  const c = (ticker: string, liquidity: number | null, o: Partial<CatalogRow> = {}) => ({ ticker, liquidity, paused: false, price: 10, ...o });
  assert.deepEqual(tradable([c("A", 5e3), c("B", null), c("C", 2e6), c("D", 9e5, { paused: true }), c("E", 0.2), c("F", 0)]).map((x) => x.ticker), ["C", "A", "E"]);
});

test("a sibling issuer can supply a labelled reference without overriding the leading share or its raw price",()=>{
 const row:CatalogRow={mint:"main",symbol:"SGOVx",ticker:"SGOV",company:"Treasury fund",issuer:"xStocks",sector:"Bond funds",decimals:8,multiplier:1,paused:false,price:101,change24h:null,liquidity:50,volume24h:0,icon:null};
 const ref={source:"Ondo" as const,symbol:"SGOVon",asOf:1795513500000,price:99,change:.02};
 const [c]=byCompany([row,{...row,mint:"other",symbol:"SGOVon",issuer:"Ondo",liquidity:1,dayReference:ref}]);
 assert.equal(c.mint,row.mint);assert.equal(c.price,101);assert.equal(c.change24h,null);assert.equal(c.dayReference,ref);
 assert.equal(byCompany([{...row,change24h:0},c.alt[0]])[0].dayReference,undefined);
});
