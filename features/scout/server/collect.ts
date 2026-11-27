import { WEB_URL, WORKER_URL, ROLE } from "@/lib/server/role";
import { USDC } from "@/features/wallet/model/pnl";
import type { Token } from "@/features/spot/server/tokens";
import type { LendBook } from "@/features/earn/model/lend";
import type { LpPool } from "@/features/earn/model/lpyields";
import { rateRows,poolRows } from "../model/earnDecision";
import { classifyProbes } from "../model/migration";
import { addMigration,pending,setSize,saveProbe,probes,finishMigration,saveRates,type Probe } from "./decisionStore";
export const workerOrigin=()=>ROLE==="all" ? "http://127.0.0.1:"+(process.env.PORT || 3000) : WORKER_URL;
export const webOrigin=()=>ROLE==="all" ? workerOrigin() : WEB_URL;
export async function readJson<T>(base:string,url:string,ms=6000):Promise<T> {
  const r=await fetch(base+url,{cache:"no-store",signal:AbortSignal.timeout(ms)});
  if(!r.ok) throw new Error("source "+r.status);
  return r.json();
}
type Route={error?:string;priceImpactPct?:string;outAmount?:string;otherAmountThreshold?:string;routePlan?:{swapInfo?:{label?:string}}[]};
async function quote(a:string,b:string,amount:string) {
  const q=new URLSearchParams({in:a,out:b,amount,slippageBps:"50"});
  try {
    const r=await fetch(workerOrigin()+"/api/swap/quote?"+q,{cache:"no-store",signal:AbortSignal.timeout(3500)});
    const j=await r.json() as Route;
    if(!r.ok) return {state:/NO_ROUTES_FOUND|COULD_NOT_FIND_ANY_ROUTE|no route for/i.test(j.error || "")?"no_route" as const:"unavailable" as const};
    if(!j.routePlan?.length || !j.outAmount || !/^\d+$/.test(j.outAmount) || BigInt(j.outAmount)===0n) return {state:"unavailable" as const};
    return {state:"quoted" as const,quote:j};
  } catch {return {state:"unavailable" as const};}
}
async function migrations() {
  const now=Date.now();
  const pulse=await readJson<{migrated:Token[]}>(workerOrigin(),"/api/tokens/pulse").catch(()=>null);
  // Limit background quote traffic to four simultaneous cohorts. Once the entry window
  // passes a sample stays missing; delayed observations must never fill past buckets.
  for(const t of (pulse?.migrated || []).slice().reverse()) {
    if(!t.graduatedAt || now<t.graduatedAt || now-t.graduatedAt>60_000) continue;
    addMigration(t.mint,t.symbol,t.graduatedPool,t.graduatedAt,now);
  }
  const rows=pending(), admitted=new Set(rows.filter(r=>Date.now()-r.seen<=320_000 && (r.amount || Date.now()-r.seen<20_000)).slice(0,4).map(r=>r.mint));
  for(const r of rows) {
    const age=Date.now()-r.seen, minute=Math.round(age/60_000), history=probes(r.mint);
    if(age>320_000 || history.some(p=>p.minute===5)) {finishMigration(r.mint,classifyProbes(history),Date.now());continue;}
    if(!admitted.has(r.mint) || Math.abs(age-minute*60_000)>20_000 || history.some(p=>p.minute===minute)) continue;
    let amount=r.amount;
    if(!amount && minute===0) {
      const res=await quote(USDC,r.mint,"100000000");
      if(res.quote?.outAmount){amount=res.quote.outAmount;setSize(r.mint,amount);}
      else {saveProbe(r.mint,{minute,at:Date.now(),state:"size_unavailable",impact:null,outAmount:null,minOut:null,venues:null});continue;}
    }
    if(!amount) continue;
    const response=await quote(r.mint,USDC,amount), q=response.quote;
    const impact=q?.priceImpactPct?.trim() ? Math.abs(Number(q.priceImpactPct)) : NaN;
    const p:Probe={minute,at:Date.now(),state:response.state,impact:Number.isFinite(impact)?impact:null,outAmount:q?.outAmount??null,minOut:q?.otherAmountThreshold??null,venues:q?.routePlan?.map(l=>l.swapInfo?.label).filter(Boolean).join(", ")||null};
    if(Math.abs(p.at-r.seen-minute*60_000)<=20_000) saveProbe(r.mint,p);
  }
}
async function rates(){
  const w=workerOrigin();
  await Promise.allSettled([
    readJson<LendBook>(w,"/api/worker/lend/markets").then(b=>saveRates(rateRows(b),b.at)),
    readJson<{pools:LpPool[];at:number}>(w,"/api/worker/lpyields").then(b=>saveRates(poolRows(b.pools),b.at)),
  ]);
}
export function startCollector() {
  const startedAt=Date.now();
  let busy=false,lastRates=0,marketBusy=false,candle=-1,nextMarket=0;
  const markets=["SOL","BTC","ETH","XRP","ADA","LINK","AVAX","LTC","BCH","AAVE","NEAR"];
  const recordMarket=async()=>{
    const bar=Math.floor(Date.now()/300_000);
    if(bar!==candle){candle=bar;nextMarket=0;}
    if(marketBusy || nextMarket>=markets.length)return;
    const symbol=markets[nextMarket++]; marketBusy=true;
    try {const {decision}=await import("./decide");await decision("perps",symbol);}
    catch(e){if(Date.now()-startedAt>60_000)console.warn("[scout] market observation postponed",symbol,e instanceof Error?e.name:"error");}
    finally {marketBusy=false;}
  };
  const run=async()=>{
    if(busy)return;busy=true;
    try {if(Date.now()-lastRates>1800_000){lastRates=Date.now();await rates();}await migrations();}
    catch(e){console.warn("[scout] observation postponed",e instanceof Error?e.name:"error");}
    finally{busy=false;}
  };
  const timer=setInterval(()=>{void run();void recordMarket();},15_000);timer.unref();
}
