import { shared } from "@/lib/server/shared";
import { compositeDay, referencePage, type DayReference } from "../model/references";
import type { Row } from "../model/archiveGap";
import { archive } from "./equityArchive";

const frames:Record<number,string>={60:"1m",300:"5m",900:"15m",3600:"1h",14400:"4h",86400:"1d"};
type Contract = {symbol:string; baseCoin:string; baseCoinName:string; quoteCoin:string; displayNameEn:string; conceptPlate?:string[]};
type Candle = {time:number;open:number;high:number;low:number;close:number;synthetic?:boolean;volumeObservation?:{quoteVolume?:number;count?:number}};
interface State { tickers:Set<string>; verified:number; attempted:number; lookup?:Promise<void>; checkingDays:boolean; days:Map<string,DayReference>; tried:Map<string,number> }
const state=()=>shared<State>("stock-contract-history",()=>({tickers:new Set(),verified:0,attempted:0,checkingDays:false,days:new Map(),tried:new Map()}));

async function contracts() {
  const s=state(), now=Date.now();
  if (now-s.verified>6*3600_000 && now-s.attempted>60_000 && !s.lookup) {
    s.attempted=now;
    s.lookup=(async()=>{
      const r=await fetch("https://api.mexc.com/api/v1/contract/detail",{cache:"no-store",signal:AbortSignal.timeout(3500)});
      if (!r.ok) throw Error("Contract directory unavailable");
      const payload=await r.json() as {data:Contract[]};
      if(!Array.isArray(payload.data)) throw Error("Invalid contract directory");
      const tickers=new Set<string>();
      for(const c of payload.data) {
        const t=c.baseCoinName;
        if(/^[A-Z0-9.-]{1,14}$/.test(t) && c.baseCoin===t+"STOCK" && c.symbol===c.baseCoin+"_USDT" && c.quoteCoin==="USDT" &&
           c.displayNameEn===t+"_USDT PERPETUAL" && c.conceptPlate?.includes("mc-trade-zone-usstocks")) tickers.add(t);
      }
      if(tickers.size) { s.tickers=tickers; s.verified=Date.now(); }
    })().catch(()=>{}).finally(()=>{s.lookup=undefined});
  }
  await s.lookup;
  return s.tickers;
}

async function indexPage(series:string,sec:number,before?:number,limit=600) {
  const market="eq:US:"+series;
  const query=new URLSearchParams({market, interval:frames[sec], limit:String(limit),history:"full",gap_policy:"recorded"});
  if (before) query.set("before",String(before*1000));
  const r=await fetch("https://api.ticking.dev/api/public/engine/candles?"+query,{cache:"no-store",signal:AbortSignal.timeout(2400)});
  if (!r.ok) throw Error("Index unavailable");
  const data=await r.json(), id=data?.identity;
  if(data.market!==market || data.interval!==frames[sec] || id?.market!==market || id?.series!=="tick_index" || id?.aggregation!=="tick_index_v1" ||
     id?.quote!=="USD" || id?.venue!=="ticking" || data.fillPolicy!=="recorded" || !Array.isArray(data.candles) || data.candles.length>limit) throw Error("Index identity mismatch");
  const rows:Row[]=data.candles.filter((c:Candle)=>!c.synthetic && c.time<=Date.now() && c.time%(sec*1000)===0).map((c:Candle)=>
    [c.time/1000,c.open,c.high,c.low,c.close,c.volumeObservation?.quoteVolume ?? 0,c.volumeObservation?.count ?? 0]);
  return referencePage(market,"Ticking equity composite",sec,rows,before,data.hasMore===true);
}

/** The live composite and historical archive are independent price series. */
export async function liveIndexPage(ticker:string, interval:number, before?:number) {
  const result=await indexPage(ticker,interval,before);
  return {...result,series:"index:"+ticker,source:"Ticking · "+ticker+" live equity index"};
}

export async function stockContractPage(ticker:string,sec:number,before?:number) {
  if (!(await contracts()).has(ticker)) return null;
  const query=new URLSearchParams({symbol:ticker+"STOCK",interval:String(sec)});
  if(before) query.set("before",String(before));
  let page=await indexPage(ticker+"STOCK",sec,before).catch(()=>null);
  if(!page?.cols.t.length) {
    const stored=await archive(query,1500).catch(()=>null);
    if(stored?.cols.t.length) page=stored;
  }
  return page && {...page,series:"contract:"+ticker,source:"Ticking · "+ticker+" equity perp reference"};
}

export function contractDay(ticker:string) {
  const r=state().days.get(ticker);
  return r && Date.now()-r.asOf<20*60_000 ? r : undefined;
}

// A single queue per server, shared by all list views. Only read indices for
// listed shares whose native and issuer returns could not answer the question.
export function warmContractDays(tickers:string[], liquid:Set<string>) {
  const s=state();
  if(s.checkingDays || !tickers.length) return;
  s.checkingDays=true;
  void (async()=>{
    const known=await contracts();
    for(const t of new Set(tickers)) {
      if((!known.has(t) && !liquid.has(t)) || Date.now()-(s.tried.get(t) ?? 0)<10*60_000) continue;
      s.tried.set(t,Date.now());
      try {
        const candidates=[...(liquid.has(t) ? [t] : []),...(known.has(t) ? [t+"STOCK"] : [])];
        for (const series of candidates) {
          const page=await indexPage(series,300,undefined,320).catch(()=>null);
          const ref=page && compositeDay(page,Date.now());
          if(ref) { s.days.set(t,{...ref,symbol:series===t ? t : t+" equity perp"}); break; }
        }
      } catch { /* other shares keep their turn */ }
      await new Promise<void>(done=>setTimeout(done,1200).unref());
    }
  })().finally(()=>{s.checkingDays=false;});
}
