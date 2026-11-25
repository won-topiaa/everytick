import test from "node:test";
import assert from "node:assert/strict";
import { archiveGap, restoreArchive, type EquityPage } from "./archiveGap.ts";

function page(times: number[], sec: number, more = true): EquityPage {
  return { series: "eq:US:NVDA", source: "Ticking equity composite", interval: sec, more,
    first: times[0] ?? null, last: times.at(-1) ?? null,
    cols: { t:times, o:times.map((_,i)=>10+i), h:times.map((_,i)=>12+i), l:times.map((_,i)=>9+i),
      c:times.map((_,i)=>11+i), v:times.map(()=>2), n:times.map(()=>1) } };
}
test("fills a missing archived five-minute page boundary using only same-series minute OHLC and volume",()=>{
  const raw = page([3000,3300],300), fine = page(Array.from({length:10},(_,i)=>3600+i*60),60);
  assert.deepEqual(archiveGap(raw,4200),{step:60,start:3600,end:4200});
  const answer = restoreArchive(raw,fine,4200);
  assert.deepEqual(answer.cols.t,[3000,3300,3600,3900]);
  assert.deepEqual([answer.cols.o[2],answer.cols.h[2],answer.cols.l[2],answer.cols.c[2],answer.cols.v[2],answer.cols.n[2]],[10,16,9,15,10,5]);
  assert.deepEqual(raw.cols.t,[3000,3300]); assert.equal(archiveGap(answer,4200),null);
  assert.equal(restoreArchive(raw,{...fine,series:"eq:US:TSLA"},4200),raw);
  assert.equal(restoreArchive(raw,{...fine,source:"venue"},4200),raw);
});
test("a missing or invalid minute cannot produce a candle and an existing native candle wins",()=>{
  const raw=page([3000,3600,4200],300);
  assert.equal(archiveGap(raw,4500)?.end,4200);
  assert.equal(restoreArchive(raw,page([3900,3960,4080,4140],60,false),4200),raw);
  const invalid=page([3900,3960,4020,4080,4140],60,false);invalid.cols.l[1]=Infinity;
  assert.equal(restoreArchive(raw,invalid,4200),raw);
  const overlapping=page(Array.from({length:15},(_,i)=>3300+i*60),60,false);
  const out=restoreArchive(raw,overlapping,4200);
  assert.deepEqual(out.cols.t,[3000,3300,3600,3900,4200]);
  assert.equal(out.cols.h[2],raw.cols.h[1]);
});
test("long outages are paged backwards through inspected windows without skipping unexamined history",()=>{
  const old=page([300,600],300);
  const fine=page(Array.from({length:10},(_,i)=>6000+i*60),60);
  const result=restoreArchive(old,fine,6600);
  assert.deepEqual(result.cols.t,[6000,6300]);assert.equal(result.more,true);assert.equal(result.first,300);
  assert.equal(archiveGap(old,result.cols.t[0])?.end,6000);
  assert.equal(archiveGap(fine,9000),null);
  assert.equal(restoreArchive(old,page([6000,6060,6120,6180,6240],60),6240),old);
});

test("an older uninspected gap remains reachable instead of being skipped inside a repaired page",()=>{
  const raw=page([300,600,3000,3300,3600,3900,4200,4500,4800,5100,5400,5700,6600],300);
  const fine=page(Array.from({length:10},(_,i)=>6000+i*60),60);
  const result=restoreArchive(raw,fine,6600);
  assert.equal(result.cols.t[0],3000);assert.equal(result.more,true);
  assert.deepEqual(result.cols.t.slice(-3),[6000,6300,6600]);
});
