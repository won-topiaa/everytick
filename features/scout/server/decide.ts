import { closedPrices,TASKS,VERSION,type Task,type Sample,type CandleColumns } from "../model/decision";
import {rateRows,poolRows,type RateRow} from "../model/earnDecision";
import type {LendBook,LendAccount} from "@/features/earn/model/lend";
import type {LpPool} from "@/features/earn/model/lpyields";
import {parseAccount} from "@/features/perps/model/account";
import type {MarketRow} from "@/features/perps/useLive";
import type {WalletLp} from "@/features/earn/server/lpmove";
import type {Token} from "@/features/spot/server/tokens";
import type {Front} from "@/features/news/model/front";
import type {Row as VenueRow} from "@/features/perps/model/venues";
import {workerOrigin,webOrigin,readJson} from "./collect";
import {rateSeries,migrationRead,recordAssessment} from "./decisionStore";
import {createAssessmentCache} from "../model/assessmentCache";

export const SCOPES=[...Object.keys(TASKS),"overview","migration","swap","preipo","portfolio","news","options","venues","chain","outlook"] as const;
const ADDRESS=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const memo=new Map<string,{until:number;value:Promise<unknown>}>();
function cached<T>(key:string,ttl:number,read:()=>Promise<T>):Promise<T> {
  const now=Date.now(), prev=memo.get(key);
  if(prev && now<prev.until)return prev.value as Promise<T>;
  if(memo.size>=256)memo.delete(memo.keys().next().value!);
  const value=read();memo.set(key,{until:now+ttl,value});
  value.catch(()=>{if(memo.get(key)?.value===value)memo.delete(key);});return value;
}
const sec=()=>Math.floor(Date.now()/1000);
type Chart={cols:CandleColumns;interval:number;feed?:string;symbol?:string;complete?:boolean;loading?:boolean};
const fitAssessment=createAssessmentCache();
function measured(task:Task,key:string,source:string,data:Sample[]) {
  const now=sec(), assessment=fitAssessment(task,key,source,data,now);
  const last=assessment.asOf!=null?data.findLast(p=>p.t===assessment.asOf):undefined;
  if(!last)return {...assessment,forward:null};
  const recorded=recordAssessment(task,key,source,last,now,data,assessment);
  return {...assessment,...recorded};
}
async function chartRisk(task:"perps"|"spot"|"stocks",key:string) {
  const web=task==="perps", step=TASKS[task].step;
  const j=await readJson<Chart>(web?webOrigin():workerOrigin(),web?"/api/live/candles?symbol="+encodeURIComponent(key)+"&interval=300":"/api/tokens/"+key+"/candles?interval=300");
  if(!j.cols?.c?.length || j.interval!==step || (web && j.symbol?.toUpperCase()!==key.toUpperCase())) throw new Error("chart unavailable");
  return {instrument:key,source:web?"Everytick "+j.feed+" candles":"Everytick token candles",historyComplete:j.complete??null,loading:j.loading??false,
    assessment:measured(task,key,web?String(j.feed):"token candles",closedPrices(j.cols,step,sec()))};
}
async function ratesFor(scope:Task) {
  if(scope==="lp") {
    const b=await readJson<{at:number;pools:LpPool[]}>(workerOrigin(),"/api/worker/lpyields");
    return {at:b.at,rows:poolRows(b.pools)};
  }
  const b=await readJson<LendBook>(workerOrigin(),"/api/worker/lend/markets");
  return {at:b.at,rows:rateRows(b).filter(r=>r.scope===scope)};
}
async function rateHistory(row:RateRow):Promise<{source:string;data:Sample[]}> {
  if(row.source==="Kamino reserve" && ADDRESS.test(String(row.facts.market)) && ADDRESS.test(row.id)) {
    return cached("kamino:"+row.scope+":"+row.id,3600_000,async()=>{
      const q=new URLSearchParams({frequency:"day",start:new Date(Date.now()-730*86400_000).toISOString(),end:new Date().toISOString()});
      const x=await readJson<{reserve:string;history:{timestamp:string;metrics:{borrowInterestAPY:number;supplyInterestAPY:number}}[]}>("https://api.kamino.finance","/kamino-market/"+row.facts.market+"/reserves/"+row.id+"/metrics/history?"+q,7000);
      if(x.reserve!==row.id || !x.history?.length)throw new Error("Kamino history unavailable");
      return {source:"Kamino daily interest APY, excluding rewards",data:x.history.map(h=>({t:Math.floor(Date.parse(h.timestamp)/1000),v:row.scope==="earn"?h.metrics.supplyInterestAPY:h.metrics.borrowInterestAPY}))};
    });
  }
  if(row.scope==="lp" && /^[a-f\d-]{36}$/i.test(row.id)){
    return cached("llama:"+row.id,3600_000,async()=>{
      const x=await readJson<{data:{timestamp:string;apy:number}[]}>("https://yields.llama.fi","/chart/"+row.id,7000);
      return {source:"DefiLlama pool APY history",data:x.data.map(h=>({t:Math.floor(Date.parse(h.timestamp)/1000),v:h.apy}))};
    });
  }
  return {source:"Everytick daily observations",data:rateSeries(row.scope,row.id)};
}
async function rateDecision(scope:Task,asset:string) {
  const book=await cached("rates:"+scope,30_000,()=>ratesFor(scope));
  const rows=book.rows.filter(r=>!asset || r.symbol.toLowerCase()===asset.toLowerCase() || r.id===asset);
  const selected=rows.length===1?rows[0]:undefined;
  let assessment=null,historySource:string|null=null;
  if(selected?.observed && selected.rate!=null){
    const points=await rateHistory(selected).catch(()=>({source:"Everytick daily observations",data:rateSeries(scope,selected.id)}));
    historySource=points.source;assessment=measured(scope,selected.id,points.source,points.data);
  }
  return {asOf:book.at,matched:rows.length,rows:rows.slice(0,12),historySource,assessment};
}
async function detail(scope:string,asset:string,wallet:string|null) {
  const w=workerOrigin(),v=webOrigin();
  if(scope==="outlook"){const {getOutlook}=await import("./outlook");return getOutlook(asset || "SOL");}
  if(scope==="overview"){
    const key=asset || "SOL";
    const scopes=ADDRESS.test(key)?["spot","migration","stocks"]:["perps","venues","earn","lending","staking","stocks","news"];
    const results=await Promise.allSettled(scopes.map(s=>decision(s,key)));
    return {instrument:key,markets:Object.fromEntries(results.map((r,i)=>[scopes[i],r.status==="fulfilled"?r.value.data:{status:"unavailable"}]))};
  }
  if(["earn","lending","lp","staking"].includes(scope))return rateDecision(scope as Task,asset);
  if(scope==="migration")return migrationRead(asset || undefined);
  if(scope==="perps")return chartRisk("perps",asset || "SOL");
  if(scope==="spot"){
    if(!ADDRESS.test(asset)){
      if(!asset)return migrationRead();
      const hits=await readJson<{items:Token[]}>(w,"/api/tokens/search?q="+encodeURIComponent(asset));
      return {matches:hits.items.slice(0,8).map(t=>({symbol:t.symbol,mint:t.mint,name:t.name})),select:"Use an exact mint to assess this token."};
    }
    return { ...await chartRisk("spot",asset).catch(()=>({instrument:asset,assessment:null,chartStatus:"unavailable"})), migration:migrationRead(asset).events[0]??null };
  }
  if(scope==="stocks"){
    const cat=await cached("stocks",60_000,()=>readJson<{scannedAt:number;rows:[string,string,string,string,number|null,number|null,string|null,string,number][]}>(w,"/api/tokens/stocks?slim=1"));
    const rows=cat.rows.filter(r=>!asset || r[3]===asset || r[0].toLowerCase()===asset.toLowerCase() || r[1].toLowerCase().includes(asset.toLowerCase()));
    const instruments=rows.slice(0,12).map(r=>({ticker:r[0],company:r[1],mint:r[3],tokenPrice:r[4],issuers:r[7],liquidityUsd:r[8]}));
    return {catalogueAt:cat.scannedAt,instruments,...(rows.length===1?await chartRisk("stocks",rows[0][3]).catch(()=>({assessment:null,chartStatus:"unavailable"})):{})};
  }
  if(scope==="preipo") {
    const j=await readJson<{at:number;preipo:{mint:string;symbol:string;company:string;price:number|null;liquidity:number}[]}>(w,"/api/tokens/preipo");
    const rows=j.preipo.filter(r=>!asset || r.mint===asset || r.symbol.toLowerCase()===asset.toLowerCase() || r.company.toLowerCase().includes(asset.toLowerCase()));
    return {asOf:j.at,rows:rows.slice(0,10),...(rows.length===1?await chartRisk("stocks",rows[0].mint).catch(()=>({assessment:null,chartStatus:"unavailable"})):{})};
  }
  if(scope==="swap"){
    const [input,output,amount,...rest]=asset.split(":");
    if(rest.length || !ADDRESS.test(input) || !ADDRESS.test(output) || input===output || !/^[1-9]\d{0,19}$/.test(amount||""))
      return {requires:"inputMint:outputMint:rawAmount (raw units of the input token)"};
    const q=new URLSearchParams({in:input,out:output,amount,slippageBps:"50"});
    const r=await fetch(w+"/api/swap/quote?"+q,{cache:"no-store",signal:AbortSignal.timeout(6000)});
    const j=await r.json();
    if(!r.ok){if(/NO_ROUTES_FOUND|COULD_NOT_FIND_ANY_ROUTE|no route for/i.test(j.error||""))return {state:"no_route",input,output,amount};throw Error("quote unavailable");}
    return {state:"quoted",input,output,amount,estimatedRaw:j.outAmount,minimumRaw:j.otherAmountThreshold,slippageBps:j.slippageBps,priceImpactFraction:j.priceImpactPct,slot:j.contextSlot,venues:j.routePlan?.map((leg:{swapInfo:{label:string}})=>leg.swapInfo.label),observedAt:Date.now()};
  }
  if(scope==="predict"){
    const [p,id,ticker]=asset.split(":");
    const q=new URLSearchParams({p,range:"1w"});
    if(p==="polymarket" && /^\d{6,90}$/.test(id))q.set("token",id);
    else if(p==="kalshi" && /^[A-Z0-9.-]{1,40}$/.test(id) && /^[A-Z0-9.-]{1,80}$/.test(ticker)){q.set("series",id);q.set("ticker",ticker);}
    else return {requires:"Use polymarket:YES_TOKEN or kalshi:SERIES:TICKER from the selected prediction market."};
    const h=await readJson<{points:{t:number;p:number}[]}>(v,"/api/predict/history?"+q);
    return {source:p,instrument:asset,assessment:measured("predict",asset,p,h.points.map(x=>({t:x.t,v:x.p})))};
  }
  if(scope==="news"){
    const j=await readJson<Front>(w,"/api/worker/news/front");
    const list=[j.lead,...j.top,...j.sections.flatMap(s=>s.stories)].filter(s=>s!=null);
    const matches=list.filter(s=>!asset || s.markets.some(m=>m.toLowerCase()===asset.toLowerCase()) || s.title.toLowerCase().includes(asset.toLowerCase()));
    return {newest:j.newest,stories:[...new Map(matches.map(s=>[s.url,s])).values()].slice(0,6).map(s=>({title:s.title,source:s.source,at:s.time,url:s.url}))};
  }
  if(scope==="venues"){
    const j=await readJson<{time:number;rows:VenueRow[]}>(w,"/api/worker/venues",9000);
    return {asOf:j.time,rows:j.rows.filter(r=>!asset || r.symbol.toUpperCase()===asset.toUpperCase()).slice(0,5)};
  }
  if(scope==="options"){
    const j=await readJson<{symbol:string;venue:string;asof:number;levels:Record<string,unknown>}>(v,"/api/options?symbol="+encodeURIComponent(asset||"BTC"));
    return {symbol:j.symbol,source:j.venue,asOf:j.asof,levels:j.levels};
  }
  if(scope==="portfolio"){
    if(!wallet || !ADDRESS.test(wallet))return {requires:"Connect your wallet."};
    const perp=async()=>{
      const [raw,book]=await Promise.all([readJson<{open:boolean;stale?:boolean}>(v,"/api/live/account?light=1&authority="+wallet),
        cached("portfolio-perp-marks",4000,()=>readJson<{markets:MarketRow[]}>(v,"/api/live/markets"))]);
      if(!book.markets.length || typeof raw.open!=="boolean")throw Error("Perp source unavailable");
      const a=parseAccount(raw,book.markets);
      return {venue:"Phoenix",stale:raw.stale===true,positions:a.positions.length,equityUsd:a.equity,exposureUsd:a.exposure,holdings:a.positions.slice(0,12).map(p=>({symbol:p.symbol,side:p.side,size:p.size,liquidationEstimate:p.liq}))};
    };
    const [holdings,loans,perps,lp]=await Promise.allSettled([readJson<{total:number;sol:number;rows:{mint:string;usd:number|null}[]}>(w,"/api/wallet/holdings?owner="+wallet),readJson<LendAccount>(w,"/api/worker/lend/positions?wallet="+wallet),perp(),readJson<WalletLp>(w,"/api/wallet/lp?owner="+wallet,7000)]);
    const h=holdings.status==="fulfilled"?holdings.value:null,l=loans.status==="fulfilled"?loans.value:null;
    const pools=lp.status==="fulfilled"?lp.value:null;
    return {perps:perps.status==="fulfilled"?perps.value:null,liquidityPositions:pools?{asOf:pools.at,stale:pools.stale,partial:pools.more,pools:pools.pools.length,positions:pools.pools.reduce((n,p)=>n+p.rows.length,0),outOfRange:pools.pools.reduce((n,p)=>n+p.rows.filter(r=>!r.inRange).length,0)}:null,spot:h?{valueUsd:h.total,sol:h.sol,assets:h.rows.length}:null,lending:l?{suppliedUsd:l.suppliedUsd,borrowedUsd:l.borrowedUsd,loanToValue:l.ltv,liquidationLtv:l.liquidationLtv}:null};
  }
  return readJson<object>(w,"/api/worker/front");
}
export async function decision(scope:string,asset:string,wallet:string|null=null):Promise<{model:string;scope:string;asset:string;data:unknown;retrievedAt:number}>{
  if(!SCOPES.includes(scope) || asset.length>150 || /[\x00-\x1f]/.test(asset) || (scope==="migration" && asset && !ADDRESS.test(asset)))throw new RangeError("Invalid scope or instrument");
  const norm = asset && !ADDRESS.test(asset) && ["perps","outlook","options","venues"].includes(scope) ? asset.toUpperCase() : asset;
  const make=async()=>({model:VERSION,scope,asset:norm,data:await detail(scope,norm,wallet),retrievedAt:Date.now()});
  return (scope==="portfolio" || scope==="swap")?make():cached("view:"+scope+":"+norm,scope==="migration"?3000:8000,make);
}
