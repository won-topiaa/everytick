import assert from "node:assert/strict";
import test from "node:test";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {DatabaseSync} from "node:sqlite";
import {join} from "node:path";
import {assess} from "./decision.ts";

test("shadow and incumbent are issued once and compared on identical matured outcomes after a gap",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"scout-paired-"));
  const old=process.env.DATA_DIR;process.env.DATA_DIR=dir;
  try {
    const {recordAssessment}=await import("../server/decisionStore.ts");
    const rows=Array.from({length:360},(_,i)=>({t:1700000000+i*86400,v:.03+((i%10)<5?0:.009)}));
    const last=rows.at(-1)!,m=assess("lending",rows,last.t);
    if(!m.comparison)throw Error("expected a trained assessment");
    const evaluated=m;
    function stored(at:number,history:typeof rows,incumbent:number,candidate:number){
      const tail=history.at(-1)!;
      const a={...evaluated,status:"estimated" as const,probability:incumbent,comparison:{...m.comparison!,active:"incumbent",incumbent:{...m.comparison!.incumbent,probability:incumbent},candidate:{...m.comparison!.candidate,probability:candidate}}};
      return recordAssessment("lending","reserve","rates",tail,at,history,a);
    }
    const first=stored(last.t,rows,.2,.8);assert.equal(first.comparison?.active,"incumbent");
    assert.equal(first.probability,.2);assert.equal(stored(last.t,rows,.9,.1).probability,.2);
    const extended=rows.concat(Array.from({length:10},(_,k)=>({t:last.t+(k+1)*86400,v:last.v+.01})));
    const end=extended.at(-1)!.t;
    const report=stored(end,extended,.3,.4).comparison!.pairedForward!;
    assert.equal(report.both,1);assert.equal(report.settled,1);
    assert.ok(Math.abs(Number(report.candidateBrier)-.04)<1e-10);
    assert.ok(Math.abs(Number(report.incumbentBrier)-.64)<1e-10);
    const connection=new DatabaseSync(join(dir,"scout-observations.sqlite"));
    const put=connection.prepare("INSERT INTO forecast VALUES(?,?,?,?,?,?,?,?,?,?,?)");
    const day=Math.floor(end/86400)*86400, now=day+80000;
    const candles=Array.from({length:350},(_,i)=>({t:now-(349-i)*300,v:90+(i%8<4?0:1),range:.02}));
    const state=assess("perps",candles,now);if(!state.comparison)throw Error("untrained fixture");
    for(const key of ["one-day","eight-days"]){
      for(let i=0;i<160;i++){
        const t=key==="one-day"?day+i*300:day-(1+Math.floor(i/20))*86400+(i%20)*300;
        for(const [version,p] of [["scout-risk-1",.25],["scout-risk-2-candidate",.75]] as const)
          put.run("perps",key,"ref",version,t,t,100,p,"estimated",1,t+300);
      }
      const fixture={...state,comparison:{...state.comparison,candidate:{...state.comparison.candidate,probability:.75,status:"estimated" as const}}};
      const gate=recordAssessment("perps",key,"ref",candles.at(-1)!,now,candles,fixture);
      assert.equal(gate.comparison?.promotion.days,key==="one-day"?1:8);
      assert.equal(gate.comparison?.active,key==="one-day"?"incumbent":"candidate");
      if(key==="eight-days")assert.equal(gate.probability,.75);
    }
    connection.close();

  } finally {if(old==null)delete process.env.DATA_DIR;else process.env.DATA_DIR=old;rmSync(dir,{recursive:true,force:true});}
});
