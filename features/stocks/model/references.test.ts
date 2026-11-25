import { strict as assert } from "node:assert";
import test from "node:test";
import { observedIssuerDay, compositeDay, krakenDay, ondoDays, referencePage } from "./references.ts";
const now=1_800_000_000_000;
const points=[{timestamp:now-86400000,price:"90"},{timestamp:now-3600000,price:"95"},{timestamp:now,price:"99"}];
const asset={ticker:"CAT",symbol:"CATon",underlyingMarket:{ticker:"CAT"},primaryMarket:{symbol:"CATon",price:"99",priceChangePct24h:"10",priceHistory24h:points}};
test("Ondo matches issuer and underlying and requires both ends of the 24h period",()=>{
  const map=(v:typeof asset)=>ondoDays({lastUpdatedAt:new Date(now).toISOString(),assets:[v]},now);
  assert.equal(map(asset).get("CATon")?.change,.1);
  assert.equal(map({...asset,underlyingMarket:{ticker:"C"}}).size,0);
  assert.equal(map({...asset,primaryMarket:{...asset.primaryMarket,priceHistory24h:points.slice(1)}}).size,0);
  assert.equal(map({...asset,primaryMarket:{...asset.primaryMarket,priceChangePct24h:""}}).size,0);
});
test("Kraken genuine flat returns are distinct from an inactive, stale or different market",()=>{
  const t={symbol:"CMCSAx/USD",timestamp:new Date(now).toISOString(),last:25,volume:4,trades:1,change_pct:0};
  assert.equal(krakenDay(t,now)?.change,0);
  assert.equal(krakenDay({...t,trades:0},now),undefined);
  assert.equal(krakenDay({...t,symbol:"CMCSA/EUR"},now),undefined);
  assert.equal(krakenDay(t,now+86400_001),undefined);
});
test("observed samples aggregate in order, leave gaps open and obey the exclusive page cursor",()=>{
  const p=referencePage("share:mint","pool",300,[[600,5,6,4,6,12,2],[660,6,8,5,7,5,1],[720,0,2,0,1,1,1],[1200,7,9,6,8,3,1],[1500,8,10,7,9,2,1]],1500);
  assert.deepEqual(p.cols,{t:[600,1200],o:[5,7],h:[8,9],l:[4,6],c:[7,8],v:[17,3],n:[3,1]});
  assert.equal(p.more,false);
});

test("composite return uses two closed bars and never calls a session gap a 24h return",()=>{
  const base=Math.floor(now/300000)*300-86400-300;
  const p=referencePage("eq:US:ABC","Ticking equity composite",300,[[base,5,5,5,5,0,0],[base+86400,6,6,6,6,0,0],[base+86700,12,12,12,12,0,0]]);
  assert.ok(Math.abs(compositeDay(p,now)!.change-.2)<1e-8);
  assert.equal(compositeDay(p,now+86400000),undefined);
});

test("a newly sampled issuer price and a stale yesterday price cannot establish a rolling return",()=>{
 const last={at:now,price:120},base={at:now-86400_000,price:100};
 assert.equal(observedIssuerDay("IJRx",[last],now),undefined);
 assert.equal(observedIssuerDay("IJRx",[{...base,at:base.at-700000},last],now),undefined);
 assert.ok(Math.abs(observedIssuerDay("IJRx",[base,last],now)!.change-.2)<1e-8);
});
