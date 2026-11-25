import { krakenDay, ondoDays, type DayReference } from "../model/references";
import { shared } from "@/lib/server/shared";

type Registry = { lines?: Map<string,{values:number[];at:number}>; loadingLines?:boolean; values: Map<string,{ref:DayReference; readAt:number}>; next: number; pending?: Promise<void> };
const registry = () => shared<Registry>("stock-day-references", () => ({values:new Map(),next:0}));

// Subscribe once per refresh. A zero-trade market must not contribute a fictitious 0% move.
function kraken(symbols: string[]): Promise<Map<string,DayReference>> {
  return new Promise(resolve => {
    const values = new Map<string,DayReference>(), pending=new Set(symbols.map(s=>s+"/USD"));
    if (!pending.size) { resolve(values); return; }
    const ws=new WebSocket("wss://ws.kraken.com/v2");
    const finish=()=>{ clearTimeout(timeout); resolve(values); if (ws.readyState < 2) ws.close(); };
    const timeout=setTimeout(finish,6000);
    ws.onopen=()=>{
      const all=[...pending];
      for(let i=0;i<all.length;i+=40) ws.send(JSON.stringify({method:"subscribe",params:{channel:"ticker",symbol:all.slice(i,i+40),snapshot:true}}));
    };
    ws.onmessage=event=>{
      try {
        const msg=JSON.parse(String(event.data));
        if(msg.channel==="ticker" && Array.isArray(msg.data)) for(const tick of msg.data) {
          if(!pending.delete(tick.symbol)) continue;
          const ref=krakenDay(tick,Date.now()); if(ref) values.set(ref.symbol,ref);
        }
        if (!pending.size) finish();
      } catch { /* ignore unrelated or malformed frames */ }
    };
    ws.onerror=finish; ws.onclose=finish;
  });
}

// One public OHLC read at a time for the whole screener, independent of page views.
// Kraken explicitly publishes the last traded price for quiet hours. Volume is never inferred.
async function refreshLines(symbols:string[], memo:Registry) {
  if (memo.loadingLines) return;
  memo.loadingLines=true;
  const lines=memo.lines ??= new Map();
  try {
    for (const symbol of symbols) {
      if (Date.now()-(lines.get(symbol)?.at ?? 0)<15*60_000) continue;
      const now=Math.floor(Date.now()/1000), pair=symbol+"USD";
      const query=new URLSearchParams({pair,interval:"60",since:String(now-25*3600),asset_class:"tokenized_asset"});
      try {
        const response=await fetch("https://api.kraken.com/0/public/OHLC?"+query,{cache:"no-store",signal:AbortSignal.timeout(3000)});
        if (response.status===429) break;
        if (response.ok) {
          const data=await response.json(), rows=data?.result?.[pair];
          if (Array.isArray(rows)) {
            const points=rows.filter(b=>Array.isArray(b) && Number.isSafeInteger(b[0]) && b[0]>=now-86400 && b[0]<=now && Number(b[4])>0 && Number.isFinite(Number(b[4])));
            if (points.length>1 && points.some(b=>b[7]>0)) lines.set(symbol,{at:Date.now(),values:points.map(b=>Number(b[4]))});
          }
        }
      } catch { /* try this share again on a later pass */ }
      await new Promise<void>(done=>setTimeout(done,1100).unref());
    }
  } finally { memo.loadingLines=false; }
}

export function refreshReferences(shares: {issuer:string;symbol:string}[]) {
  const memo=registry();
  if (!shares.length || memo.pending || Date.now()<memo.next) return;
  memo.next=Date.now()+5*60_000;
  const ondo=async()=>{
    const r=await fetch("https://app.ondo.finance/api/v2/assets",{cache:"no-store",signal:AbortSignal.timeout(6500)});
    if (!r.ok) throw Error("Ondo prices unavailable");
    return ondoDays(await r.json(),Date.now());
  };
  const xs=[...new Set(shares.filter(s=>s.issuer==="xStocks" && /^[A-Z0-9.-]{1,19}x$/.test(s.symbol)).map(s=>s.symbol))];
  memo.pending=Promise.allSettled([ondo(),kraken(xs)]).then(results=>{
    for(const result of results) if(result.status==="fulfilled") for(const [s,ref] of result.value) memo.values.set(s,{ref,readAt:Date.now()});
    const prices=results[1];
    if (prices.status==="fulfilled") void refreshLines([...prices.value.keys()],memo);
  }).finally(()=>{memo.pending=undefined;});
}

export function dayReference(symbol:string, issuer:string): DayReference | undefined {
  const sample=registry().values.get(symbol);
  if (!sample || Date.now()-sample.readAt>10*60_000) return;
  const {ref}=sample;
  if (!ref || !((issuer==="Ondo" && ref.source==="Ondo") || (issuer==="xStocks" && ref.source==="Kraken"))) return;
  if (Date.now()-ref.asOf > (ref.source==="Ondo" ? 30*60_000 : 86_400_000)) return;
  const line=ref.source==="Kraken" ? registry().lines?.get(symbol) : undefined;
  return line && Date.now()-line.at<30*60_000 ? {...ref,spark:line.values} : ref;
}
