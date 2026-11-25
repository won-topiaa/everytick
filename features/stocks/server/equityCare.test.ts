import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { EquityPage } from "../model/archiveGap.ts";
import { EquityCareDb, type Job } from "./equityCareDb.ts";
import { inspectEquity, inspectRetries } from "./equityInspection.ts";

import { decodeArchivePage } from "./equityArchive.ts";

const job: Job = { symbol: "XYZ", sec: 300, lane: "recent", cursor: 0, attempts: 0 };
function page(sec: number, times: number[]): EquityPage {
  return {series:"eq:US:XYZ",source:"Ticking equity composite",interval:sec,more:true,first:600,last:times.at(-1)??null,
    cols:{t:times,o:times.map(()=>10),h:times.map(()=>12),l:times.map(()=>9),c:times.map(()=>11),
      v:times.map(()=>3),n:times.map(()=>1)}};
}
const native = page(300,[600,900]);
const fine = page(60,Array.from({length:10},(_,i)=>1200+i*60));

test("worker finds a seam without a chart request and persists exact bars, history cursor and fallback across restart",async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),"stock-care-"));
  const file=path.join(dir,"care.sqlite");
  try {
    const writer=new EquityCareDb(file);
    writer.register([job.symbol],1800);
    const picked=writer.next("recent",1800)!;
    const result=await inspectEquity(picked,1800,async(_,sec)=>sec===300?native:fine);
    writer.commit(picked,result,1801);
    writer.commit(picked,result,1802);
    writer.db.close();
    const reader=new EquityCareDb(file,true);
    assert.equal(reader.health(1803).verifiedBars,2);
    assert.equal(reader.next("history",1803)?.cursor,1200);
    const answer=reader.overlay(native,1800);
    assert.deepEqual(answer.cols.t,[600,900,1200,1500]);
    assert.deepEqual(answer.cols.v,[3,3,15,15]);
    assert.deepEqual(reader.snapshot("XYZ",300,0,1803)?.cols.t,answer.cols.t);
    assert.equal(reader.snapshot("XYZ",300,0,1803)?.stale,true);
    assert.equal(reader.snapshot("XYZ",300,600,1803),null);
    assert.equal(reader.snapshot("OTHER",300,0,1803),null);
    const corrected=page(300,[600,900,1200,1500]);
    assert.deepEqual(reader.overlay(corrected,1800).cols.v,corrected.cols.v);
    const foreign = {...native,source:"other"};
    assert.equal(reader.overlay(foreign,1800),foreign);
    reader.db.close();
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test("incomplete bucket is retried, survives outages, and clears only when its own observations arrive",async()=>{
  const db=new EquityCareDb(":memory:");
  db.register(["XYZ"],1800);
  const some=page(60,[1200,1260,1380,1440,1500,1560,1620,1680,1740]);
  const first=await inspectEquity(job,1800,async(_,sec)=>sec===300?native:some);
  assert.deepEqual(first.retryEnds,[1500]);
  db.commit(job,first,1800);
  let retry=db.retry(2100)!;
  db.fail(retry,2100);
  assert.equal(db.retry(2101),undefined);
  retry=db.retry(2200)!;
  const empty=await inspectEquity(retry,2200,async(_,sec)=>sec===300?native:page(60,[]));
  assert.deepEqual(empty.retryEnds,[1500]);
  db.commit(retry,empty,2200);
  retry=db.retry(10000)!;
  const pass=await inspectEquity(retry,10000,async(_,sec)=>sec===300?native:page(60,fine.cols.t.slice(0,5)));
  db.commit(retry,pass,10000);
  assert.equal(db.retry(20000),undefined);
  assert.equal(db.health(10001).verifiedBars,2);
  db.db.close();
});
test("empty source windows do not fabricate closed-session bars and foreign series cannot be joined",async()=>{
  const empty=await inspectEquity(job,1800,async(_,sec)=>sec===300?native:page(60,[]));
  assert.equal(empty.outcome,"no-observations");
  assert.deepEqual(empty.rows,[]);
  assert.deepEqual(empty.retryEnds,[]);
  await assert.rejects(inspectEquity(job,1800,async(_,sec)=>sec===300?native:{...fine,series:"eq:US:OTHER"}));
});

test("one corrupt native candle becomes a repairable gap while the surrounding native observations survive",async()=>{
  const corrupt=page(300,[600,900,1200,1500]);
  corrupt.cols.h[2]=0;
  const q=new URLSearchParams({symbol:"XYZ",interval:"300"});
  const clean=decodeArchivePage(corrupt,q);
  assert.deepEqual(clean.cols.t,[600,900,1500]);
  const inspected=await inspectEquity(job,1800,async(_,sec)=>sec===300?clean:page(60,fine.cols.t.slice(0,5)));
  assert.deepEqual(inspected.rows,[[1200,10,12,9,11,15,5]]);
  assert.throws(()=>decodeArchivePage({...corrupt,source:"other"},q));
});

test("a known failed market and the desk's other frames can run ahead of an untouched catalog",()=>{
  const db=new EquityCareDb(":memory:");
  db.register(Array.from({length:1700},(_,i)=>"S"+i),1000);
  db.register(["NVDA"],1001);
  const failure=db.recentFrame(300,1002)!;
  db.fail(failure,1002);
  assert.equal(db.failed(1016),undefined);
  assert.equal(db.failed(1017)?.symbol,failure.symbol);
  assert.equal(db.desk(1017)?.symbol,"NVDA");
  assert.equal(db.recentFrame(86400,1017)?.sec,86400);
  assert.notEqual(db.next("recent",1017)?.symbol,failure.symbol);
  db.db.close();
});

test("retained equity history survives a missing live market and can continue checking older pages", async () => {
  const reads: [number,number][]=[];
  const result=await inspectEquity(job,3000,async (_,sec,before)=>{
    reads.push([sec,before]);
    if(before) throw new Error("unavailable live extension");
    return sec===300 ? native : page(60,[900,960,1020,1080,1140]);
  });
  assert.deepEqual(reads,[[300,0],[60,0]]);
  assert.equal(result.outcome,"awaiting-observations");
  assert.equal(result.next,1200);
  const db=new EquityCareDb(":memory:");
  db.register(["XYZ"],3000);
  db.commit(job,result,3000);
  assert.deepEqual(db.snapshot("XYZ",300,0,3001)?.cols.t,[600,900]);
  assert.equal(db.next("history",3001)?.cursor,1200);
  db.db.close();
});

test("three neighboring retry windows use two reads and only native or complete evidence clears a window",async()=>{
  const db=new EquityCareDb(":memory:");
  db.register(["XYZ"],1000);
  db.commit(job,{page:native,rows:[],next:0,outcome:"incomplete-source",retryEnds:[1500,1800,2100]},1000);
  const seed=db.retry(1301)!;
  const group=db.retryNeighbors(seed,1301);
  assert.equal(group.length,3);
  const reads: [number,number][]=[];
  const answer=await inspectRetries(group,async(_,sec,before)=>{
    reads.push([sec,before]);
    if(sec===300) return page(300,[600,900,1500]);
    return page(60,[1200,1260,1320,1380,1440,1800,1860]);
  });
  assert.deepEqual(reads,[[300,2100],[60,2100]]);
  assert.deepEqual(answer.rows.map(r=>r[0]),[1200]);
  assert.deepEqual(answer.retryEnds,[2100]);
  db.commit(seed,answer,1301);
  assert.equal(db.retry(2200)?.cursor,2100);
  assert.equal(db.health(1301).verifiedBars,1);
  db.db.close();
});

test("a shortened archive page cannot consume a neighboring retry outside its coverage",async()=>{
  const jobs=[1500,1800].map(cursor=>({...job,cursor,lane:"retry:"+cursor}));
  const seen: number[]=[];
  const result=await inspectRetries(jobs,async(_,sec,before)=>{
    seen.push(before);
    if(sec===60) return page(60,[1200,1260,1320,1380,1440]);
    return before===1800 ? page(300,[1500]) : native;
  });
  assert.deepEqual(seen,[1800,1500,1500]);
  assert.deepEqual(result.checked,jobs.slice(0,1));
  assert.equal(result.rows.length,1);
});
