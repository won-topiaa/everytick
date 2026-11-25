import { stockContractPage } from "./contractHistory";
import { jupBars } from "@/features/charts/server/jupcharts";
import { shared } from "@/lib/server/shared";
import { chartShares } from "./catalog";
import { referencePage } from "../model/references";
import type { Row } from "../model/archiveGap";

type Source = {symbol:string; mint:string; issuer:string};
type Quote = {timestamp:number; open:number; high:number; low:number; close:number};

async function issuerBars(share:Source,interval:number,before?:number) {
  const range = interval < 3600 ? "1day" : interval < 86400 ? "1month" : "all";
  const key = share.symbol + ":" + range;
  const cache = shared<Map<string,{until:number;job:Promise<Row[]>}>>("ondo-stock-candles",()=>new Map());
  let entry=cache.get(key);
  if (!entry || Date.now()>entry.until) {
    const read=async()=>{
      const path="https://app.ondo.finance/api/v2/assets/"+encodeURIComponent(share.symbol.toLowerCase())+"/history?range="+range;
      const r=await fetch(path,{cache:"no-store",signal:AbortSignal.timeout(2200)});
      if(!r.ok) throw Error("Issuer history unavailable");
      const data=await r.json() as {primaryMarketPrice?:Quote[]};
      if(!Array.isArray(data.primaryMarketPrice) || data.primaryMarketPrice.length>5000) throw Error("Invalid issuer history");
      return data.primaryMarketPrice.filter(q=>Number.isSafeInteger(q.timestamp) && q.timestamp<=Date.now() && q.timestamp%60000===0)
        .map((q):Row=>[q.timestamp/1000,q.open,q.high,q.low,q.close,0,0]);
    };
    for(const [k,val] of cache) if (val.until<Date.now()) cache.delete(k);
    if(cache.size>=160) cache.delete(cache.keys().next().value!);
    entry={until:Date.now()+60_000,job:read()}; cache.set(key,entry);
  }
  const rows=await entry.job;
  return referencePage("ondo:"+share.mint,"Ondo · "+share.symbol+" issuer reference",interval,rows,before);
}
async function tokenBars(share:Source,interval:number,before?:number) {
  const {bars,ok}=await jupBars(share.mint,interval,Date.now(),before);
  if (!ok && !bars.length) throw Error("Share pool history unavailable");
  const rows=bars.filter(b=>b.time%interval===0 && b.time<=Date.now()/1000 && b.volume>0)
    .map((b):Row=>[b.time,b.open,b.high,b.low,b.close,b.volume,b.count]);
  return referencePage("share:"+share.mint,share.symbol+" · Solana pool trades",interval,rows,before,bars.length>=1000);
}

/** Pagination pins the source and mint. A partial archive never picks up a different instrument at its left edge. */
export async function shareHistory(ticker:string,interval:number,before?:number,feed?:string|null) {
  const shares=chartShares(ticker);
  if (shares.length && (!feed || feed==="contract:"+ticker)) {
    const page=await stockContractPage(ticker,interval,before);
    if (page?.cols.t.length || feed) return page;
  }
  for(const share of shares) {
    if (feed && !feed.endsWith(":"+share.mint)) continue;
    // Issuer identity comes from the verified mint. A chart must still work when
    // the separate screener return has expired or has not warmed on this process.
    if (share.issuer==="Ondo" && share.symbol===ticker+"on" && (!feed || feed==="ondo:"+share.mint)) {
      try {
        const page=await issuerBars(share,interval,before);
        if(feed || page.cols.t.length) return page;
      } catch (error) { if(feed) throw error; }
    }
    if (!feed || feed==="share:"+share.mint) {
      try {
        const page=await tokenBars(share,interval,before);
        if (feed || page.cols.t.length) return page;
      } catch (err) { if(feed || share===shares.at(-1)) throw err; }
    }
  }
  return null;
}
