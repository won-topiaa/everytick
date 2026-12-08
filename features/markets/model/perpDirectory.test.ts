import test from "node:test";
import assert from "node:assert/strict";
import type { MarketRow } from "../../perps/useLive";
import type { PreIpoToken } from "./preipo.ts";
import { marketRows, preIpoRows, stat } from "./perpDirectory.ts";
const market = (symbol: string, opts: Partial<MarketRow> = {}) => ({symbol, name:symbol, category:"Stocks", tags:[], volume:null, ...opts} as MarketRow);

test("picker includes every eligible market and distinguishes ETFs, equities and missing statistics", () => {
  const rows = Array.from({length:110}, (_, i) => market("M"+i));
  rows.push(market("SPY",{tags:["etf","featured"],volume:0}));
  const order={key:"volume",asc:false} as const;
  assert.equal(marketRows(rows,"","All",order).length,111);
  assert.equal(marketRows(rows,"","All",order)[0].symbol,"SPY");
  assert.equal(marketRows(rows,"","Equities",order).length,110);
  assert.deepEqual(marketRows(rows,"","ETFs",order).map(m=>m.symbol),["SPY"]);
  assert.equal(stat(rows[0],"cap"),null);
  const r=market("NVDA",{mark:120,openInterest:3,circulatingSupply:100,fundingInterval:7200,funding:0.02});
  assert.equal(stat(r,"oi"),360); assert.equal(stat(r,"cap"),12000); assert.equal(stat(r,"hourly"),0.01);
});

test("preIpoRows filters, deduplicates against listed perps, and sorts verified PreStocks cleanly", () => {
  const pre: PreIpoToken[] = [
    { mint: "m1", symbol: "SPACEX", company: "SpaceX", icon: null, price: 210, change24h: 4.5, liquidity: 500_000, volume24h: 120_000, mcap: 200e9, holders: 1200 },
    { mint: "m2", symbol: "OPENAI", company: "OpenAI", icon: null, price: 320, change24h: -1.2, liquidity: 900_000, volume24h: 400_000, mcap: 300e9, holders: 2400 },
    { mint: "m3", symbol: "STRIPE", company: "Stripe", icon: null, price: 95, change24h: 0.8, liquidity: 250_000, volume24h: 50_000, mcap: 90e9, holders: 600 },
  ];
  assert.deepEqual(preIpoRows(pre, "", { key: "volume", asc: false }).map((p) => p.symbol), ["OPENAI", "SPACEX", "STRIPE"]);
  assert.deepEqual(preIpoRows(pre, "", { key: "oi", asc: false }, new Set(["OPENAI"])).map((p) => p.symbol), ["SPACEX", "STRIPE"]);
  assert.deepEqual(preIpoRows(pre, "str", { key: "symbol", asc: true }).map((p) => p.symbol), ["STRIPE"]);
});
