import test from "node:test";
import assert from "node:assert/strict";
import type { MarketRow } from "../../perps/useLive";
import { marketRows, stat } from "./perpDirectory.ts";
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
