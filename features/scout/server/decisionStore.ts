import {promotionEvidence,type ScoredDay} from "../model/promotion.ts";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { VERSION, REFERENCE_VERSION, TASKS, outcome, type assess, type Sample, type Task } from "../model/decision.ts";
import type { RateRow } from "../model/earnDecision";

let handle: DatabaseSync | undefined;
function db() {
  if (handle) return handle;
  const dir=process.env.DATA_DIR || "/opt/everytick-terminal/data";
  mkdirSync(dir,{recursive:true});
  const store=new DatabaseSync(path.join(dir,"scout-observations.sqlite"));
  store.exec(`PRAGMA busy_timeout=1500; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY;
    CREATE TABLE IF NOT EXISTS rate(scope TEXT,id TEXT,day INTEGER,t INTEGER,value REAL,PRIMARY KEY(scope,id,day));
    CREATE TABLE IF NOT EXISTS migration(mint TEXT PRIMARY KEY,symbol TEXT,pool TEXT,occurred INTEGER,seen INTEGER,amount TEXT,done INTEGER DEFAULT 0,prior REAL,support INTEGER);
    CREATE TABLE IF NOT EXISTS probe(mint TEXT,minute INTEGER,at INTEGER,state TEXT,impact REAL,outAmount TEXT,minOut TEXT,venues TEXT,PRIMARY KEY(mint,minute));
    CREATE INDEX IF NOT EXISTS migration_seen ON migration(seen);
    CREATE TABLE IF NOT EXISTS forecast(task TEXT,instrument TEXT,source TEXT,version TEXT,asof INTEGER,issued INTEGER,value REAL,prob REAL,status TEXT,result INTEGER,settled INTEGER,PRIMARY KEY(task,instrument,source,version,asof));
    CREATE TABLE IF NOT EXISTS forecast_choice(task TEXT,instrument TEXT,source TEXT,version TEXT,asof INTEGER,candidate INTEGER,PRIMARY KEY(task,instrument,source,version,asof));
    CREATE INDEX IF NOT EXISTS forecast_pending ON forecast(task,instrument,source,version,asof) WHERE result IS NULL;
    CREATE TABLE IF NOT EXISTS outcome(mint TEXT PRIMARY KEY,result TEXT,at INTEGER); `);
  handle=store;return store;
}
export function saveRates(rows:RateRow[],at:number) {
  if(!Number.isFinite(at) || at<=0) return;
  const t=Math.floor(at/1000), day=Math.floor(t/86400);
  const s=db(), insert=s.prepare("INSERT OR IGNORE INTO rate VALUES(?,?,?,?,?)");
  s.exec("BEGIN IMMEDIATE");
  try {
    for(const r of rows) if(r.observed && r.rate!=null) insert.run(r.scope,r.id,day,t,r.rate);
    s.prepare("DELETE FROM rate WHERE day < ?").run(day-730);s.exec("COMMIT");
  } catch(e) {s.exec("ROLLBACK");throw e;}
}
export function rateSeries(scope:string,id:string):Sample[] {
  return db().prepare("SELECT t,value AS v FROM rate WHERE scope=? AND id=? ORDER BY t").all(scope,id) as unknown as Sample[];
}
export interface Migration {mint:string;symbol:string;pool:string|null;occurred:number;seen:number;amount:string|null;done:number;prior:number|null;support:number}
export interface Probe {minute:number;at:number;state:"quoted"|"no_route"|"unavailable"|"size_unavailable";impact:number|null;outAmount:string|null;minOut:string|null;venues:string|null}
export function addMigration(mint:string,symbol:string,pool:string|null,occurred:number,seen:number) {
  const s=db(), prior=s.prepare("SELECT count(*) AS n,sum(result='impact') AS pos FROM outcome WHERE result IN ('impact','below') AND at<?").get(seen)!;
  const n=Number(prior.n);
  s.prepare("INSERT OR IGNORE INTO migration(mint,symbol,pool,occurred,seen,prior,support) VALUES(?,?,?,?,?,?,?)").run(mint,symbol,pool,occurred,seen,n>=30?(Number(prior.pos)+1)/(n+2):null,n);
}
export function pending():Migration[] {return db().prepare("SELECT * FROM migration WHERE done=0 ORDER BY seen").all() as unknown as Migration[];}
export function setSize(mint:string,raw:string) {db().prepare("UPDATE migration SET amount=? WHERE mint=? AND amount IS NULL").run(raw,mint);}
export function probes(mint:string):Probe[] {return db().prepare("SELECT minute,at,state,impact,outAmount,minOut,venues FROM probe WHERE mint=? ORDER BY minute").all(mint) as unknown as Probe[];}
export function saveProbe(mint:string,p:Probe) {db().prepare("INSERT OR IGNORE INTO probe VALUES(?,?,?,?,?,?,?,?)").run(mint,p.minute,p.at,p.state,p.impact,p.outAmount,p.minOut,p.venues);}
export function finishMigration(mint:string,result:string,t:number) {
  const s=db();s.exec("BEGIN IMMEDIATE");
  try {s.prepare("INSERT OR IGNORE INTO outcome VALUES(?,?,?)").run(mint,result,t);s.prepare("UPDATE migration SET done=1 WHERE mint=?").run(mint);s.exec("COMMIT");}
  catch(e){s.exec("ROLLBACK");throw e;}
}
export function migrationRead(mint?:string) {
  const s=db(), rows=(mint?s.prepare("SELECT m.*,o.result FROM migration m LEFT JOIN outcome o USING(mint) WHERE m.mint=?").all(mint):
    s.prepare("SELECT m.*,o.result FROM migration m LEFT JOIN outcome o USING(mint) ORDER BY seen DESC LIMIT 5").all()) as unknown as (Migration & {result:string|null})[];
  return { question:"Does observed sell price impact reach 2% at a one-minute check from detection through five minutes?",
    sizing:"Raw token quantity from the first 100 USDC buy quote, fixed for all sell observations. No transactions.",
    priorPopulation:"Smoothed base rate among fully classified impact/below events; route loss and missing data reported separately.",
    outcomes:s.prepare("SELECT result,count(*) AS count FROM outcome GROUP BY result").all(),
    events:rows.map(r=>({...r,probes:probes(r.mint)})) };
}

export function forwardRecord(task:string,key:string,source:string,version:string,asOf:number,value:number,step:number,probability:number|null,status:string,series:Sample[],now:number,target:(a:number,b:number)=>boolean) {
  const s=db();
  const open=s.prepare("SELECT asof,value FROM forecast WHERE task=? AND instrument=? AND source=? AND version=? AND result IS NULL AND asof<=?").all(task,key,source,version,now-step);
  const byTime=open.length?new Map(series.map(x=>[x.t,x.v])):null;
  const tol=Math.max(1,Math.round(step*0.08));
  const findAt=(want:number):number|undefined=>{
    const exact=byTime?.get(want);
    if(exact!=null)return exact;
    let best:number|undefined, bestDiff=tol+1;
    for(const x of series){
      const diff=Math.abs(x.t-want);
      if(diff<=tol && diff<bestDiff){bestDiff=diff;best=x.v;}
    }
    return best;
  };
  const update=s.prepare("UPDATE forecast SET result=?,settled=? WHERE task=? AND instrument=? AND source=? AND version=? AND asof=? AND result IS NULL");
  for(const r of open){
    const end=findAt(Number(r.asof)+step);
    if(end!=null && Number.isFinite(end))update.run(Number(target(Number(r.value),end)),now,task,key,source,version,r.asof);
  }
  if(asOf<=now && now<asOf+step && Number.isFinite(value)){
    s.prepare("INSERT OR IGNORE INTO forecast(task,instrument,source,version,asof,issued,value,prob,status) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(task,key,source,version,asOf,now,value,probability,status);
  }
  return s.prepare("SELECT count(*) AS issued,count(result) AS settled,count(CASE WHEN prob IS NOT NULL AND result IS NOT NULL THEN 1 END) AS scored,avg(CASE WHEN result IS NOT NULL THEN (prob-result)*(prob-result) END) AS brier FROM forecast WHERE task=? AND instrument=? AND source=? AND version=?").get(task,key,source,version);
}

export function recordAssessment(task:Task,key:string,source:string,last:Sample,now:number,series:Sample[],assessment:ReturnType<typeof assess>) {
  const s=db(), comparison=assessment.comparison, step=TASKS[task].step;
  const record=(version:string,forecast:{probability:number|null;status:string})=>
    forwardRecord(task,key,source,version,last.t,last.v,step,forecast.probability,forecast.status,series,now,(a,b)=>outcome(task,a,b));
  s.exec("BEGIN IMMEDIATE");
  try {
    record(REFERENCE_VERSION,comparison?.incumbent ?? assessment);
    const candidateVersion="scout-risk-2-candidate";
    record(candidateVersion,comparison?.candidate ?? assessment);
    const paired=s.prepare(`SELECT count(*) AS settled,
      count(c.prob) AS candidateIssued, count(i.prob) AS incumbentIssued,
      count(CASE WHEN c.prob IS NOT NULL AND i.prob IS NOT NULL THEN 1 END) AS both,
      avg(CASE WHEN i.prob IS NOT NULL THEN (c.prob-c.result)*(c.prob-c.result) END) AS candidateBrier,
      avg(CASE WHEN c.prob IS NOT NULL THEN (i.prob-i.result)*(i.prob-i.result) END) AS incumbentBrier
      FROM forecast c JOIN forecast i ON i.task=c.task AND i.instrument=c.instrument AND i.source=c.source AND i.asof=c.asof
      WHERE c.task=? AND c.instrument=? AND c.source=? AND c.version=? AND i.version=? AND c.result=i.result`)
      .get(task,key,source,candidateVersion,REFERENCE_VERSION);
    const since=now-Math.max(14*86400,365*step);
    const days=s.prepare(`SELECT CAST((c.asof+?)/86400 AS INTEGER) AS day,
      count(c.prob) AS candidateIssued,count(i.prob) AS incumbentIssued,
      count(CASE WHEN c.prob IS NOT NULL AND i.prob IS NOT NULL THEN 1 END) AS both,
      avg((i.prob-i.result)*(i.prob-i.result)-(c.prob-c.result)*(c.prob-c.result)) AS gain
      FROM forecast c JOIN forecast i ON i.task=c.task AND i.instrument=c.instrument AND i.source=c.source AND i.asof=c.asof
      WHERE c.task=? AND c.instrument=? AND c.source=? AND c.version=? AND i.version=? AND c.result=i.result
      AND c.asof>=? AND c.asof+?<=? AND c.settled<=? AND i.settled<=? GROUP BY day`)
      .all(step,task,key,source,candidateVersion,REFERENCE_VERSION,since,step,now,now,now) as unknown as ScoredDay[];
    const policy=promotionEvidence(days);
    const priceInput=TASKS[task].change==="relative";
    const eligible=!!comparison && policy.reason==="validated" && comparison.candidate.probability!=null && (!priceInput || Number.isFinite(last.range));
    const identity=[task,key,source,VERSION,last.t];
    if(last.t<=now && now<last.t+step) {
      s.prepare("INSERT OR IGNORE INTO forecast_choice VALUES(?,?,?,?,?,?)").run(...identity,Number(eligible));
    }
    const choice=s.prepare("SELECT candidate FROM forecast_choice WHERE task=? AND instrument=? AND source=? AND version=? AND asof=?").get(...identity);
    const useCandidate=choice?choice.candidate===1:eligible;
    const selected=comparison?(useCandidate?comparison.candidate:comparison.incumbent):assessment;
    const forward=record(VERSION,selected);
    const published=s.prepare("SELECT prob,status FROM forecast WHERE task=? AND instrument=? AND source=? AND version=? AND asof=?")
      .get(task,key,source,VERSION,last.t) as {prob:number|null;status:string}|undefined;
    s.exec("COMMIT");
    // A corrections feed or another collector can update historical evidence mid-bar.
    // Keep the original published probability throughout its life; expired observations stay withheld.
    const probability=selected.status==="stale"?null:published?published.prob:selected.probability;
    const status=selected.status==="stale"?"stale":published?.status??selected.status;
    const evaluation=comparison && assessment.evaluation?{...assessment.evaluation,brier:useCandidate?comparison.candidate.brier:comparison.incumbent.brier,
      estimator:useCandidate?comparison.method:comparison.referenceMethod,calibration:useCandidate?comparison.candidateCalibration:comparison.referenceCalibration}:assessment.evaluation;
    return {forward,status,probability,evaluation,comparison:comparison && {active:useCandidate?"candidate":"incumbent",referenceVersion:REFERENCE_VERSION,
      method:comparison.method,incumbent:comparison.incumbent,candidate:comparison.candidate,pairedForward:paired,promotion:policy}};

  } catch(e){s.exec("ROLLBACK");throw e;}
}
