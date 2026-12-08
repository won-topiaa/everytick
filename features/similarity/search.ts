import { FRAMES, type Candle, type Input, type Series } from "./model.ts";

const features = ["20-bar trend","RSI (14)","Band width (20)","ATR / close (14)","Relative volume (20)"];
function average(v: number[]) { return v.reduce((s,x)=>s+x,0)/v.length; }
function median(v: number[]) { const a=v.slice().sort((x,y)=>x-y); return (a[(a.length-1)>>1]+a[a.length>>1])/2; }
function pct(a: number,b: number) { return (a/b-1)*100; }
function candleValid(b: Candle) {
  return Number.isSafeInteger(b.time) && [b.open,b.high,b.low,b.close].every(n=>Number.isFinite(n)&&n>0) &&
    b.high>=Math.max(b.open,b.close) && b.low<=Math.min(b.open,b.close) && Number.isFinite(b.volume) && b.volume>=0;
}
function prepare(s: Series, q: Input) {
  const step=FRAMES[q.timeframe], sorted=new Map<number,Candle>();
  for (const b of s.candles) if (candleValid(b) && b.time+step<=q.as_of) sorted.set(b.time,b);
  const bars=[...sorted.values()].sort((a,b)=>a.time-b.time).slice(-6000);
  const segments:number[]=[], active=[0], logs=bars.map(b=>Math.log(b.close));
  for (let i=0;i<bars.length;i++) {
    segments[i]=i && bars[i].time-bars[i-1].time===step?segments[i-1]:i;
    active.push(active[i]+Number(bars[i].high>bars[i].low || bars[i].volume>0 || bars[i].count>0));
  }
  return {symbol:s.symbol,source:s.source,bars,segments,active,logs};
}
type Prepared = ReturnType<typeof prepare>;
function validWindow(s:Prepared,start:number,end:number) {
  return start>=0 && end<s.bars.length && s.segments[end]<=start && s.active[end+1]-s.active[start]>=(end-start+1)*.6;
}
function shape(s:Prepared,start:number,n:number) {
  const path=s.logs.slice(start,start+n), mean=average(path);
  const sd=Math.sqrt(average(path.map(x=>(x-mean)**2)));
  return sd>1e-10 ? path.map(x=>(x-mean)/sd) : null;
}
function state(s:Prepared,end:number) {
  const window=s.bars.slice(end-19,end+1), last=window[19], mean=average(window.map(b=>b.close));
  const sd=Math.sqrt(average(window.map(b=>(b.close-mean)**2))), volume=average(window.map(b=>b.volume));
  let gains=0,losses=0,tr=0;
  for (let i=6;i<20;i++) {
    const b=window[i], prev=window[i-1].close, delta=b.close-prev;
    gains+=Math.max(0,delta);losses+=Math.max(0,-delta);
    tr+=Math.max(b.high,prev)-Math.min(b.low,prev);
  }
  // Fixed dimensionless scales keep the metric independent of later observations.
  return [Math.asinh((last.close/mean-1)/.025),gains+losses?2*gains/(gains+losses)-1:0,
    Math.log1p(4*sd/mean*50),Math.log1p(tr/14/last.close*100),volume>0?Math.log1p(last.volume/volume):NaN];
}
function difference(a:number[],b:number[]) {
  return a.map((v,i)=>({name:features[i],gap:Math.abs(v-b[i])})).filter(f=>Number.isFinite(f.gap)).sort((x,y)=>x.gap-y.gap);
}
function warp(a:number[],b:number[]) {
  const n=a.length,band=Math.ceil(n*.1);
  let prev=new Float64Array(n+1).fill(Infinity),cur=new Float64Array(n+1);prev[0]=0;
  for(let i=1;i<=n;i++) {
    cur.fill(Infinity);
    for(let j=Math.max(1,i-band);j<=Math.min(n,i+band);j++) cur[j]=(a[i-1]-b[j-1])**2+Math.min(prev[j],cur[j-1],prev[j-1]);
    [cur,prev]=[prev,cur];
  }
  return 1/(1+Math.sqrt(prev[n]/n));
}
/**
 * The least shape score (DTW similarity, `warp`) a match needs while the shape leads the search (weight at least
 * half; owner, 3 Dec 2026). Below it the path is only loosely alike (about 0.78 correlation unwarped), and at half
 * and half such windows ranked first on indicator state alone (hourly BTC: shape 0.56-0.66, state 0.87-0.97).
 * A state-led search is not held to it.
 */
export const SHAPE_FLOOR=.6;
function returns(bars:Candle[],base:number) { return bars.map(b=>pct(b.close,base)); }
function outcome(bars:Candle[],base:number) {
  let peak=base,drawdown=0,high=base;
  for(const b of bars){peak=Math.max(peak,b.close);drawdown=Math.min(drawdown,pct(b.close,peak));high=Math.max(high,b.high);}
  return {return_pct:pct(bars[bars.length-1].close,base),mfe_pct:pct(high,base),close_drawdown_pct:drawdown};
}
export function search(q:Input, query:Series, others:Series[]=[]) {
  const target=prepare(query,q), n=q.window_size, k=q.top_k, step=FRAMES[q.timeframe], horizon=Math.max(...q.forecast_horizons);
  const end=target.bars.length-1, start=end-n+1, anchor=target.bars[end]?.time??null;
  const inputs=[target,...others.filter(s=>s.symbol!==target.symbol).map(s=>prepare(s,q))];
  const coverage=inputs.map(s=>({symbol:s.symbol,source:s.source,bars:s.bars.length,first:s.bars[0]?.time??null,last:s.bars.at(-1)?.time??null}));
  type Match={symbol:string;source:string;start_time:number;end_time:number;outcome_end:number;score:number;fractal:number;state:number;closest:string[];furthest:string[];historical:number[];after:number[];outcomes:Record<number,ReturnType<typeof outcome>>};
  const matches:Match[]=[];
  const summary_stats:Record<number,{sample_count:number;up_count:number;win_rate:number;avg_return_pct:number;median_return_pct:number;avg_mfe_pct:number;avg_close_drawdown_pct:number}>={};
  const floor=q.weights.fractal>=.5?SHAPE_FLOOR:null;
  const report={symbol:q.symbol,timeframe:q.timeframe,as_of:q.as_of,query_end:anchor,query_start:target.bars[start]?.time??null,coverage,eligible_windows:0,query_path:[] as number[],matches,summary_stats,
    shape_floor:floor,status:"insufficient_history" as "insufficient_history"|"no_close_shape"|"matched"};
  if (!validWindow(target,start,end)) return report;
  const qp=shape(target,start,n);if(!qp)return report;
  const qs=state(target,end), cutoff=target.bars[start].time, weight=q.weights.fractal;
  report.query_path=returns(target.bars.slice(start),target.bars[start].close);
  type Candidate={s:Prepared;i:number;path:number[];state:number;gaps:ReturnType<typeof difference>;coarse:number;score:number;fractal:number};
  const candidates:Candidate[]=[];
  for(const s of inputs) for(let i=n-1;i+horizon<s.bars.length;i++) {
    if(s.bars[i+horizon].time+step>cutoff)break;
    if(!validWindow(s,i-n+1,i) || s.segments[i+horizon]>i-n+1)continue;
    const path=shape(s,i-n+1,n);if(!path)continue;
    const gaps=difference(qs,state(s,i));
    const scoreState=1/(1+Math.sqrt(average(gaps.map(f=>f.gap**2))));
    const corr=path.reduce((sum,v,j)=>sum+v*qp[j],0)/n;
    candidates.push({s,i,path,gaps,state:scoreState,coarse:weight*(1+Math.min(1,Math.max(-1,corr)))/2+(1-weight)*scoreState,score:0,fractal:0});
  }
  report.eligible_windows=candidates.length;
  candidates.sort((a,b)=>b.coarse-a.coarse);
  // Reserve candidates from distinct dates before refining, so a single volatile week cannot fill the shortlist.
  const shortlist:Candidate[]=[],bins=new Map<string,number>();
  for(const c of candidates){const key=c.s.symbol+"/"+Math.floor(c.i/n);const count=bins.get(key)??0;if(count>=4)continue;
    bins.set(key,count+1);shortlist.push(c);if(shortlist.length===128)break;}
  for(const c of shortlist){c.fractal=warp(qp,c.path);c.score=weight*c.fractal+(1-weight)*c.state;}
  shortlist.sort((a,b)=>b.score-a.score || a.s.bars[a.i].time-b.s.bars[b.i].time);
  for(const c of shortlist){
    const {bars}=c.s, i=c.i, first=i-n+1, from=bars[first].time, until=bars[i+horizon].time+step;
    if(floor!=null && c.fractal<floor)continue;
    if(matches.some(m=>from<m.outcome_end && until>m.start_time))continue;
    const base=bars[i].close,outcomes:Match["outcomes"]={};
    for(const h of q.forecast_horizons)outcomes[h]=outcome(bars.slice(i+1,i+h+1),base);
    matches.push({symbol:c.s.symbol,source:c.s.source,start_time:from,end_time:bars[i].time,outcome_end:until,score:c.score,fractal:c.fractal,state:c.state,
      closest:c.gaps.filter(f=>f.gap<=.35).slice(0,2).map(f=>f.name),furthest:c.gaps.filter(f=>f.gap>.35).slice(-2).reverse().map(f=>f.name),
      historical:returns(bars.slice(first,i+1),bars[first].close),after:returns(bars.slice(i+1,i+horizon+1),base),outcomes});
    if(matches.length===k)break;
  }
  for(const h of q.forecast_horizons)if(matches.length){
    const v=matches.map(m=>m.outcomes[h]),r=v.map(x=>x.return_pct),up=r.filter(x=>x>0).length;
    summary_stats[h]={sample_count:r.length,up_count:up,win_rate:up/r.length,avg_return_pct:average(r),median_return_pct:median(r),
      avg_mfe_pct:average(v.map(x=>x.mfe_pct)),avg_close_drawdown_pct:average(v.map(x=>x.close_drawdown_pct))};
  }
  // windows enough to compare, none of them close enough in shape
  report.status=matches.length?"matched":floor!=null&&shortlist.length?"no_close_shape":"insufficient_history";return report;
}
export type Report=ReturnType<typeof search>;
