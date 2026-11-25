/** Everytick's fast, CPU-only probability model. Each instrument is fitted to its own
 * timestamped observations. No order path, model provider or credentials are involved. */
export const VERSION = "scout-risk-2.1";
export const REFERENCE_VERSION = "scout-risk-1";
// Update this list only after comparison on an independent, chronological replay.
const PROMOTED_TASKS: ReadonlySet<Task> = new Set<Task>(["perps"]);
export const TASKS = {
  perps: { label: "Absolute price move ≥0.30% over the next 5 minutes", step: 300, threshold: 0.003, change: "relative" },
  spot: { label: "Absolute price move ≥2% over the next 5 minutes", step: 300, threshold: 0.02, change: "relative" },
  stocks: { label: "Tokenized share price moves ≥1% over the next 5 minutes", step: 300, threshold: 0.01, change: "relative" },
  earn: { label: "Supply APY falls ≥0.25 percentage points in 24 hours", step: 86400, threshold: 0.0025, change: "down" },
  lending: { label: "Borrow APY rises ≥0.25 percentage points in 24 hours", step: 86400, threshold: 0.0025, change: "up" },
  staking: { label: "Staking APY falls ≥0.25 percentage points in 24 hours", step: 86400, threshold: 0.0025, change: "down" },
  lp: { label: "Pool APY falls ≥2 percentage points in 24 hours", step: 86400, threshold: 2, change: "down" },
  predict: { label: "Market-implied probability moves ≥5 percentage points in an hour", step: 3600, threshold: 0.05, change: "absolute" },
} as const;
export type Task = keyof typeof TASKS;
export interface Sample { t: number; v: number; range?: number }
interface Case { t: number; y: number; group: number; x:number[] }
interface Counts { n: number; hits: number; buckets: { n: number; hits: number }[] }
const counts = (): Counts => ({ n: 0, hits: 0, buckets: Array.from({ length: 4 }, () => ({ n: 0, hits: 0 })) });
const base = (s: Counts) => (s.hits + 1) / (s.n + 2);
function record(s: Counts, c: Case) {
  s.n++; s.hits += c.y; s.buckets[c.group].n++; s.buckets[c.group].hits += c.y;
}
function estimate(s: Counts, group: number, smoothing: number) {
  const b = s.buckets[group];
  return smoothing ? (b.hits + smoothing * base(s)) / (b.n + smoothing) : base(s);
}
function delta(task: Task, a: number, b: number) {
  const mode = TASKS[task].change;
  if (mode === "relative") return Math.abs(b / a - 1);
  if (mode === "absolute") return Math.abs(b - a);
  return mode === "down" ? a - b : b - a;
}
export const outcome=(task:Task,a:number,b:number)=>delta(task,a,b)>=TASKS[task].threshold;
function bucket(task: Task, a: number, b: number) {
  const d = delta(task, a, b) / TASKS[task].threshold;
  return d < 0 ? 0 : d < 0.5 ? 1 : d < 1 ? 2 : 3;
}
// Each bin stores decayed counts at its own last observation. Empty bins fall back to
// the long-run frequency of the previous move. The current outcome enters after scoring.
function regimeModel(task: Task) {
  const directional = TASKS[task].change === "up" || TASKS[task].change === "down";
  const bins = Array.from({length: 8}, () => ({weight: 0, hits: 0, t: 0}));
  const horizon = TASKS[task].step * 48;
  function bin(x: number[]) {
    const vol = x[2];
    const level = vol < 0.35 ? 0 : vol < 0.70 ? 1 : vol < 1.15 ? 2 : 3;
    return bins[level + (directional && x[4] > 0 ? 4 : 0)];
  }
  function decay(at: number, from: number) {
    return Math.exp(-Math.LN2 * (at - from) / horizon);
  }
  return {
    probability(t: number, x: number[], prior: number) {
      const b = bin(x), f = decay(t, b.t);
      return (b.hits * f + 12 * prior) / (b.weight * f + 12);
    },
    observe(c: Case) {
      const b = bin(c.x), f = decay(c.t, b.t);
      b.weight = b.weight * f + 1; b.hits = b.hits * f + c.y; b.t = c.t;
    },
  };
}
export function assess(task: Task, inputs: Sample[], now: number) {
  const spec = TASKS[task], byTime = new Map<number,Sample>();
  for (const row of inputs) {
    const {t,v}=row;
    if (Number.isSafeInteger(t) && t > 0 && t <= now && Number.isFinite(v)
      && (spec.change !== "relative" || v > 0) && (task !== "predict" || (v >= 0 && v <= 1))) byTime.set(t,row);
  }
  const rows = Array.from(byTime.values()).sort((a,b) => a.t-b.t).slice(-6000);
  const consecutive = (a: Sample,b: Sample) => Math.abs(b.t - a.t - spec.step) <= spec.step * 0.08;
  const cases: Case[] = [];
  // State before each outcome. Reset after a gap rather than treating a market closure as a move.
  let lastFeatures:number[]|null=null, slow=0,fast=0, streak=0, fastRange=0, slowRange=0, rangeCount=0;
  for (let i=1;i<rows.length;i++) {
    const a=rows[i-1], b=rows[i];
    if(!consecutive(a,b)){lastFeatures=null;fast=0;slow=0;streak=0;rangeCount=0;continue;}
    const scaled=delta(task,a.v,b.v)/spec.threshold;
    if(lastFeatures) cases.push({t:b.t,group:bucket(task,rows[i-2].v,a.v),x:lastFeatures,y:Number(scaled>=1)});
    const log=Math.log1p(Math.min(20,Math.abs(scaled)));
    fast=streak?0.5*log+0.5*fast:log;
    slow=streak?0.12*log+0.88*slow:log;
    streak++;
    lastFeatures=[1,log,fast,slow,Math.sign(b.v-a.v)*log,fast-slow];
    if (b.range != null && Number.isFinite(b.range) && b.range >= 0 && spec.change === "relative") {
      const width=Math.log1p(Math.min(40,b.range/spec.threshold));
      fastRange=rangeCount?0.4*width+0.6*fastRange:width;
      slowRange=rangeCount?0.08*width+0.92*slowRange:width;
      rangeCount++;
      lastFeatures.push(width,fastRange,slowRange);
    } else rangeCount=0;
  }
  const last = rows.at(-1), prev = rows.at(-2);
  const info = { model: VERSION, task, question:spec.label, horizonSeconds:spec.step, asOf:last?.t ?? null, observations:rows.length, labelled:cases.length };
  const fresh = !!(last && prev && consecutive(prev,last) && now-last.t < spec.step);
  if (cases.length < 150) return { ...info, status:"collecting" as const, probability:null, evaluation:null, comparison:null };
  const trainEnd = Math.floor(cases.length*0.6), testStart = Math.floor(cases.length*0.8);
  const s = counts(), regime = regimeModel(task);
  // Small adaptive logistic heads compete with the pooled base rate and smoothed
  // conditional frequencies. Training and validation never use the final test slice.
  const heads=[0.05,0.2].map(rate=>({rate,w:Array<number>(6).fill(0),ss:Array<number>(6).fill(1)}));
  function logit(w:number[],x:number[]){let z=0;for(let i=0;i<w.length;i++)z+=w[i]*x[i];return 1/(1+Math.exp(-Math.max(-25,Math.min(25,z))));}
  const rangeHead={w:[0,0,0,0,0,0],ss:[1,1,1,1,1,1],n:0};
  function rangeFeatures(x:number[]) {return [1,x[6],x[7],x[8],x[2],x[6]-x[7]];}
  function learn(c:Case){
    if(c.x.length===9){
      const x=rangeFeatures(c.x),error=logit(rangeHead.w,x)-c.y;
      for(let j=0;j<x.length;j++){
        const g=error*x[j]+(j?0.001*rangeHead.w[j]:0);
        rangeHead.ss[j]+=g*g;rangeHead.w[j]-=0.12*g/Math.sqrt(rangeHead.ss[j]);
      }
      rangeHead.n++;
    }
    record(s,c); regime.observe(c);
    for(const h of heads){const err=logit(h.w,c.x)-c.y;for(let j=0;j<h.w.length;j++){
      const g=err*c.x[j]+(j?0.001*h.w[j]:0);h.ss[j]+=g*g;h.w[j]-=h.rate*g/Math.sqrt(h.ss[j]);
    }}
  }
  for (const c of cases.slice(0,trainEnd)) learn(c);
  const candidates = [0,8,32,128,-1,-2], loss = candidates.map(() => 0);
  const predict=(k:number,g:number,x:number[])=>k<0?logit(heads[-k-1].w,x):estimate(s,g,k);
  // Compare the proposed mixture with each possible incumbent on exactly the same
  // validation cases. Selection ends before any inner test outcome is observed.
  const mixLoss = candidates.map(() => 0), rangeLoss=candidates.map(()=>0);
  function mix(old: number, local: number) { return (old + 2 * local) / 3; }
  for (let i=trainEnd; i<testStart; i++) {
    const c = cases[i], local = regime.probability(c.t,c.x,estimate(s,c.group,32));
    const rangePrediction=c.x.length===9 && rangeHead.n>=60?logit(rangeHead.w,rangeFeatures(c.x)):null;
    for (let j=0; j<candidates.length; j++) {
      const old = predict(candidates[j],c.group,c.x);
      loss[j] += (old-c.y)**2;
      rangeLoss[j] += ((rangePrediction==null?old:(rangePrediction+old)/2)-c.y)**2;
      mixLoss[j] += (mix(old,local)-c.y)**2;
    }
    learn(c);
  }
  const winner = loss.indexOf(Math.min(...loss)), k = candidates[winner];
  const useMix = mixLoss[winner] + 0.001 * (testStart-trainEnd) < loss[winner];
  const useRange=rangeLoss[winner]+0.00025*(testStart-trainEnd)<(useMix?mixLoss[winner]:loss[winner]);
  const promoted = PROMOTED_TASKS.has(task) && lastFeatures?.length===9;
  let incumbentLoss=0, candidateLoss=0, baseline=0, hits=0;
  const bins=()=>Array.from({length:5},()=>({n:0,sum:0,hits:0}));
  const referenceBins=bins(), candidateBins=bins();
  function calibrate(b:ReturnType<typeof bins>,p:number,y:number) {
    const bin=b[Math.min(4,Math.floor(p*5))];bin.n++;bin.sum+=p;bin.hits+=y;
  }
  const summary=(b:ReturnType<typeof bins>)=>b.filter(v=>v.n).map(v=>({n:v.n,meanPrediction:v.sum/v.n,observed:v.hits/v.n}));
  function candidateAt(t:number, cGroup:number, x:number[], incumbent:number) {
    if(useRange)return x.length===9?(incumbent+logit(rangeHead.w,rangeFeatures(x)))/2:incumbent;
    return useMix ? mix(incumbent,regime.probability(t,x,estimate(s,cGroup,32))) : incumbent;
  }
  for (let i=testStart; i<cases.length; i++) {
    const c=cases[i], incumbent=predict(k,c.group,c.x);
    const candidate=candidateAt(c.t,c.group,c.x,incumbent);
    calibrate(referenceBins,incumbent,c.y);calibrate(candidateBins,candidate,c.y);
    incumbentLoss+=(incumbent-c.y)**2; candidateLoss+=(candidate-c.y)**2;
    baseline+=(base(s)-c.y)**2; hits+=c.y;
    learn(c);
  }
  const n=cases.length-testStart;
  const incumbentName=k<0?"adaptive-logistic-"+heads[-k-1].rate:k?"conditional-frequency-"+k:"base-rate";
  const candidateName=useRange?"intrabar-range + "+incumbentName:useMix?"decayed-regime + "+incumbentName:incumbentName;
  const evaluation={ n, hits, from:cases[testStart].t, through:cases[cases.length-1].t,
    brier:(promoted?candidateLoss:incumbentLoss)/n, baseBrier:baseline/n, estimator:promoted?candidateName:incumbentName,
    calibration:summary(promoted?candidateBins:referenceBins) };
  function forecast(loss:number, usesSignal:boolean, next:number|null) {
    const status=!fresh?"stale" as const:!usesSignal || loss>=baseline || hits<3 || n-hits<3?"baseline_only" as const:"estimated" as const;
    return {status,probability:status==="estimated"?next:null,brier:loss/n};
  }
  let current:number|null=null, proposed:number|null=null;
  if(last && prev && lastFeatures) {
    const group=bucket(task,prev.v,last.v);
    current=predict(k,group,lastFeatures);
    proposed=candidateAt(last.t+spec.step,group,lastFeatures,current);
  }
  const incumbent=forecast(incumbentLoss,k!==0,current);
  const candidate=forecast(candidateLoss,(useRange?lastFeatures?.length===9:useMix) || k!==0,proposed);
  const selected=promoted?candidate:incumbent;
  return {...info,status:selected.status,probability:selected.probability,evaluation,
    comparison:{active:promoted?"candidate":"incumbent",incumbent,candidate,method:candidateName,referenceMethod:incumbentName,referenceCalibration:summary(referenceBins),candidateCalibration:summary(candidateBins)}};

}

export interface CandleColumns { t: number[]; c: number[]; h?:number[]; l?:number[] }
export function closedPrices(cols: CandleColumns, step: number, now: number): Sample[] {
  const rows:Sample[]=[];
  for(let i=0;i<cols.t.length;i++){
    const t=cols.t[i]+step;if(t>now)continue;
    const v=cols.c[i],hi=cols.h?.[i],lo=cols.l?.[i];
    const row:Sample={t,v};
    if(hi!=null && lo!=null && Number.isFinite(hi) && lo>0 && lo<=v && v<=hi)
      row.range=Math.log(hi/lo);
    rows.push(row);
  }
  return rows;
}
