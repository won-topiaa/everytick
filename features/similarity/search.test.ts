import {test} from "node:test";
import assert from "node:assert/strict";
import {parseInput, type Candle} from "./model.ts";
import {search} from "./search.ts";
import {similarityIntent} from "./brief.ts";
const step=3600, origin=1700002800;
function tape(n:number):Candle[]{
  return Array.from({length:n},(_,i)=>{const close=100+i*.015+3*Math.sin(i/5)+Math.cos(i/9);
    return {time:origin+i*step,open:close,high:close+1,low:close-.8,close,volume:300+i%17,count:3};});
}
const candles=tape(640), asof=candles.at(-1)!.time+step;
const q=parseInput({symbol:"BTC/USDT",timeframe:"1h",window_size:30,as_of:asof},asof);
test("outcomes are mature and independent of the query; adjacent matches have disjoint paths and outcomes",()=>{
  const r=search(q,{symbol:"BTC",source:"test",candles});assert.equal(r.matches.length,5);
  for(const m of r.matches){
    assert.ok(m.outcome_end<=r.query_start!);
    for(const other of r.matches)if(other!==m)assert.ok(other.outcome_end<=m.start_time||m.outcome_end<=other.start_time);
    const i=(m.end_time-origin)/step; const net=(candles[i+5].close/candles[i].close-1)*100;
    assert.ok(Math.abs(m.outcomes[5].return_pct-net)<1e-9);assert.equal(m.after.length,20);
  }
  assert.equal(r.summary_stats[5].up_count,r.matches.filter(m=>m.outcomes[5].return_pct>0).length);
  const altered=tape(642);altered[640].close*=15;
  assert.deepEqual(search(q,{symbol:"BTC",source:"test",candles:altered}),r);
});
test("sparse, unmatured or flat input produces no fabricated outcomes",()=>{
  for(const bars of [candles.slice(-35),candles.filter((_,i)=>i%4),candles.map(b=>({...b,open:2,close:2,high:2,low:2}))]){
    const r=search(q,{symbol:"BTC",source:"test",candles:bars});assert.equal(r.status,"insufficient_history");assert.deepEqual(r.summary_stats,{});
  }
});
test("weights, instrument and timestamps validated; Korean prompt preserves instrument and frame",()=>{
  assert.throws(()=>parseInput({symbol:"BTC",weights:{fractal:-1,state:2}}));
  assert.throws(()=>parseInput({...q,as_of:asof+12},asof));assert.throws(()=>parseInput({...q,forecast_horizons:[0]}));
  assert.equal(q.symbol,"BTC");
  assert.deepEqual(similarityIntent("NVDA 4시간봉 비슷한 구간 찾아줘","SOL",["SOL","NVDA"]),{symbol:"NVDA",market_type:"market",timeframe:"4h",window_size:60});
  assert.equal(similarityIntent("Buy 1 SOL","SOL",["SOL"]),null);
});
