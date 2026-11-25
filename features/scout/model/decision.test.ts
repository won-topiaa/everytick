import assert from "node:assert/strict";
import test from "node:test";
import {assess,closedPrices,TASKS,type Sample} from "./decision.ts";
import {classifyProbes} from "./migration.ts";
import {rateRows} from "./earnDecision.ts";
import type {LendBook} from "../../earn/model/lend.ts";

const start=1700000000;
const series:Sample[]=Array.from({length:900},(_,i)=>({t:start+i*300,v:100+((i%40)>19?(i%2)*2:0)}));
const now=series.at(-1)!.t;
test("forecast uses only observable closes, preserves calibration counts and beats frequency on persistent volatility",()=>{
  const m=assess("perps",series,now);assert.equal(m.status,"estimated");assert.ok(m.evaluation && m.evaluation.brier<m.evaluation.baseBrier);
  assert.equal(m.evaluation.calibration.reduce((sum,b)=>sum+b.n,0),m.evaluation.n);
  assert.deepEqual(assess("perps",[...series,{t:now+300,v:100000}],now),m);
  assert.deepEqual(closedPrices({t:[1000,1300],c:[2,9]},300,1350),[{t:1300,v:2}]);
});
test("gaps, stale quotes and constant targets cannot issue a probability",()=>{
  assert.equal(assess("perps",series,now+301).status,"stale");
  assert.equal(assess("spot",series.map((s,i)=>({...s,t:s.t+i*300})),now*2).labelled,0);
  assert.equal(assess("perps",series.map(s=>({...s,v:1})),now).probability,null);
  assert.equal(assess("earn",[],now).probability,null);
});
test("opposite economic directions and separately reported route failures",()=>{
  assert.equal(TASKS.lending.change,"up");assert.equal(TASKS.earn.change,"down");
  const rows=Array.from({length:6},(_,minute)=>({minute,state:"quoted" as const,impact:0.005}));
  assert.equal(classifyProbes(rows),"below");assert.equal(classifyProbes(rows.slice(1)),"incomplete");
  assert.equal(classifyProbes([...rows.slice(1),{minute:0,state:"no_route",impact:null}]),"no_route");
  assert.equal(classifyProbes([{minute:2,state:"quoted",impact:0.02}]),"impact");
});
test("curator targets and paused instruments are not training observations",()=>{
  const rows=rateRows({jvaults:[{id:"a",symbol:"USDC",apy:.25,measured:false}],hylo:[{id:"b",symbol:"H",apy:.1,paused:true}]} as unknown as LendBook);
  assert.ok(rows.every(r=>!r.observed));
});

test("closed bars contribute only valid observed high/low ranges",()=>{
 const c={t:[100,400,700],c:[2,2,2],h:[3,1,10000],l:[1,1,1]};
 assert.deepEqual(closedPrices(c,300,700),[{t:400,v:2,range:Math.log(3)},{t:700,v:2}]);
});
test("fit cache reuses completed observations and invalidates corrected ranges, closes and expired data",async()=>{
 const {createAssessmentCache}=await import("./assessmentCache.ts");
 const cached=createAssessmentCache(), data=series.map(row=>({...row,range:.1}));
 const a=cached("perps","SOL","feed",data,now);
 assert.strictEqual(a,cached("perps","SOL","feed",data.map(r=>({...r})),now+1));
 data[5].range=.2;
 const b=cached("perps","SOL","feed",data,now+2);assert.notStrictEqual(a,b);
 data[8].v+=1;assert.notStrictEqual(b,cached("perps","SOL","feed",data,now+3));
 assert.equal(cached("perps","SOL","feed",data,now+300).status,"stale");
 const future=[...data,{t:now+300,v:91,range:.01}];
 const first=cached("perps","SOL","feed",future,now);
 assert.equal(first.asOf,now);assert.equal(cached("perps","SOL","feed",future,now+300).asOf,now+300);
});

test("close-only inputs keep the incumbent until market ranges are available",()=>{
 const m=assess("perps",series,now);
 assert.ok(m.comparison);assert.equal(m.comparison.active,"incumbent");
 assert.equal(m.probability,m.comparison.incumbent.probability);
});
