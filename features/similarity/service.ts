import "server-only";
import { createHash } from "node:crypto";
import { ROLE, WEB_URL, WORKER_URL } from "@/lib/server/role";
import { cap } from "@/lib/bounded";
import { FRAMES, type Input, type Candle, type Series } from "./model";
import { search, type Report } from "./search";
import { deepen } from "./history";
import { decodeCandles } from "@/features/charts/model/columns";
const local=()=>"http://127.0.0.1:"+(process.env.PORT||3000);
const web=()=>ROLE==="all"?local():WEB_URL;
const worker=()=>ROLE==="all"?local():WORKER_URL;
const endpoint="/api/v1/similarity/search";
export class SearchError extends Error { constructor(readonly status:number, message:string){super(message);} }
async function read<T>(url:string,init?:RequestInit):Promise<T>{
  const r=await fetch(url,{...init,cache:"no-store",signal:AbortSignal.timeout(10000)});
  if(!r.ok){const detail=url.endsWith(endpoint)?await r.json().catch(()=>null):null;throw new SearchError(r.status>=500?503:r.status,typeof detail?.error==="string"?detail.error:"Candle history is unavailable for this request.");}
  return r.json() as Promise<T>;
}
type Market={symbol:string;category:string;volume:number|null};
type Answer=Report & {snapshot:string;parameters:Input};
type Entry<T>={until:number;job:Promise<T>};
const barsCache=new Map<string,Entry<Series>>(), catalog=new Map<string,Entry<Market[]>>();
const snapshots=new Map<string,{until:number;answer:Answer}>();
function cached<T>(map:Map<string,Entry<T>>,key:string,ttl:number,fn:()=>Promise<T>,limit:number){
  const hit=map.get(key);if(hit && hit.until>Date.now())return hit.job;
  const job=fn().catch((err:unknown)=>{if(map.get(key)?.job===job)map.delete(key);throw err;});
  cap(map.set(key,{until:Date.now()+ttl,job}),limit);return job;
}
function markets(){return cached(catalog,"markets",30000,async()=>{
  const j=await read<{markets:Market[]}>(web()+"/api/live/markets");
  if(!j.markets?.length)throw new SearchError(503,"The market catalogue is loading.");return j.markets;
},1);}
function candles(q:Input,symbol:string):Promise<Series>{
  const sec=FRAMES[q.timeframe],ttl=Math.min(15000,sec*1000);
  return cached(barsCache,q.market_type+"/"+symbol+"/"+sec,ttl,async()=>{
    if(q.market_type==="stock"){
      const j=await read<{cols:Record<string,number[]>;series:string}>(web()+"/api/stocks/candles?symbol="+encodeURIComponent(symbol)+"&interval="+sec);
      const c=j.cols;
      if(!c.t.length)throw new SearchError(404,"No recorded equity candles for this instrument.");
      return {symbol,source:"Ticking equity composite · "+j.series,candles:c.t.map((time,i)=>({time,open:c.o[i],high:c.h[i],low:c.l[i],close:c.c[i],volume:c.v[i],count:c.n[i]}))};
    }
    if(q.market_type==="spot"){
      const j=await read<{cols?:Record<string,number[]>;loading?:boolean}>(worker()+"/api/tokens/"+encodeURIComponent(symbol)+"/candles?interval="+sec);
      if(!j.cols?.t?.length && j.loading)throw new SearchError(503,"Token history is loading. Try again shortly.");
      const c=j.cols;return {symbol,source:"Solana swap candles",candles:(c?.t??[]).map((time,i)=>({time,open:c!.o[i],high:c!.h[i],low:c!.l[i],close:c!.c[i],volume:c!.v[i],count:c!.n[i]}))};
    }
    const j=await read<{symbol:string;candles:Candle[];feed:string;note:string}>(web()+"/api/live/candles?rows=1&symbol="+encodeURIComponent(symbol)+"&interval="+sec);
    if(j.symbol!==symbol || !Array.isArray(j.candles))throw new SearchError(503,"The requested candle series is unavailable.");
    // the older bars too, as the chart reads them when scrolled back (history.ts)
    const all=await deepen(j.candles,async before=>{
      const page=await read<{cols?:unknown;more?:boolean;pending?:boolean}>(web()+"/api/live/candles?defer=1&symbol="+encodeURIComponent(symbol)+"&interval="+sec+"&before="+before);
      return {bars:decodeCandles(page),more:page.more===true,pending:page.pending===true};
    });
    return {symbol,source:[j.feed,j.note].filter(Boolean).join(" · "),candles:all};
  },32);
}
export async function similarity(q:Input,expected?:string):Promise<Answer>{
  if(ROLE==="web")return read<Answer>(worker()+endpoint,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...q,snapshot:expected})});
  if(expected){
    const saved=snapshots.get(expected);
    if(saved && saved.until>Date.now() && JSON.stringify(saved.answer.parameters)===JSON.stringify(q))return saved.answer;
  }
  let peers:string[]=[];
  if(q.market_type!=="spot" && (q.market_type!=="stock" || q.search_scope==="peers")){
    const list=await markets(),market=list.find(m=>m.symbol===q.symbol);
    if(q.market_type!=="stock" && (!market || (q.market_type==="crypto"&&market.category!=="Crypto")))throw new SearchError(404,"This instrument is not in the selected market.");
    if(q.search_scope==="peers")peers=list.filter(m=>m.category===(q.market_type==="stock" ? "Stocks" : market?.category)&&m.symbol!==q.symbol).sort((a,b)=>(b.volume??0)-(a.volume??0)||a.symbol.localeCompare(b.symbol)).slice(0,2).map(m=>m.symbol);
  }
  const [main,...rest]=await Promise.all([q.symbol,...peers].map(s=>candles(q,s)));
  const report=search(q,main,rest);
  const snapshot=createHash("sha256").update(JSON.stringify([q,report])).digest("hex").slice(0,24);
  if(expected && expected!==snapshot)throw new SearchError(409,"This chart snapshot expired. Refresh the chart matches.");
  const answer={...report,parameters:q,snapshot};
  cap(snapshots.set(snapshot,{until:Date.now()+15*60000,answer}),128);
  return answer;
}
