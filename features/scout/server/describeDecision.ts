import type {assess} from "../model/decision";
import type {RateRow} from "../model/earnDecision";
type Assessment=ReturnType<typeof assess>;
type View={
  markets?:Record<string,View>;instrument?:string;assessment?:Assessment|null;source?:string;historySource?:string;
  rows?:RateRow[];matched?:number;requires?:string;select?:string;status?:string;state?:string;slot?:number;
  minimumRaw?:string;venues?:string[];estimatedRaw?:string;stories?:{title:string;source:string}[];
  matches?:{symbol:string;mint:string}[];events?:{symbol:string;mint:string;result?:string}[];
  instruments?:{ticker:string;company:string;liquidityUsd:number}[];levels?:{expectedMove?:number};symbol?:string;
  launched1h?:number;tokens?:number;perps?:number|{positions:number;exposureUsd:number|null}|null;
  spot?:{assets:number;valueUsd:number}|null;lending?:{suppliedUsd:number;borrowedUsd:number;loanToValue:number|null}|null;
  liquidityPositions?:{positions:number;outOfRange:number}|null;
};
const money=(v:number)=>"$"+v.toLocaleString("en-US",{maximumFractionDigits:2});
const pct=(v:number)=>Number(v.toFixed(2))+"%";
const title:Record<string,string>={perps:"Perps",venues:"Venues",earn:"Earn",lending:"Lending",staking:"Stake",stocks:"Stocks",news:"News",spot:"Spot",migration:"Pool migrations"};
function forecast(a:Assessment){
  const state=a.probability!=null?pct(100*a.probability):a.status==="stale"?"Observation expired":a.status==="collecting"?"Collecting observations":"Probability withheld after validation";
  return a.question+" · "+state;
}
function rate(r:RateRow){
  const label=r.rate==null?"Rate unavailable":pct(r.rate*(r.unit==="fraction"?100:1))+" APY";
  return r.source+" "+r.symbol+" · "+label+(r.facts.measured===false?" target":"");
}
function short(x:View,scope:string){
  if(x.status==="unavailable")return "Source unavailable";
  if(x.assessment)return forecast(x.assessment);
  if(x.instruments)return x.instruments.length?x.instruments.slice(0,2).map(r=>r.company+" ("+r.ticker+")").join(", "):"No matching share";
  if(x.stories)return x.stories[0]?x.stories[0].source+" · "+x.stories[0].title:"No matching story";
  if(x.matches)return x.matches.length?x.matches.map(t=>t.symbol+" · "+t.mint).join("\n"):"No indexed match";
  if(x.rows){
    if(!x.rows.length)return "No matching instrument";
    if(scope==="venues"){
      const r=x.rows[0] as unknown as {symbol:string;quotes:{venue:string;mark:number|null}[]};
      return r.symbol+" · "+r.quotes.map(v=>v.venue+(v.mark!=null?" "+money(v.mark):"")).join(" / ");
    }
    if(scope==="preipo")return (x.rows as unknown as {symbol:string;company:string}[]).slice(0,5).map(r=>r.symbol+" "+r.company).join(", ");
    return x.rows.slice(0,2).map(rate).join(" / ")+(x.matched && x.matched>2?" · "+x.matched+" matches":"");
  }
  if(x.events)return x.events.length?x.events.map(e=>e.symbol+" · "+(e.result||"observing")).join(", "):"No recorded migration for this selection";
  if(x.state==="quoted")return "Estimated "+x.estimatedRaw+" · minimum "+x.minimumRaw+" raw output units · "+(x.venues||[]).join(" / ");
  if(x.state==="no_route")return "No route for this size";
  if(scope==="portfolio"){
    const lines=[];
    if(x.spot)lines.push("Spot · "+x.spot.assets+" tokens · "+money(x.spot.valueUsd));
    if(x.lending)lines.push("Earn / lending · supplied "+money(x.lending.suppliedUsd)+" · borrowed "+money(x.lending.borrowedUsd));
    if(x.perps && typeof x.perps==="object")lines.push("Phoenix · "+x.perps.positions+" open positions");
    if(x.liquidityPositions)lines.push("Liquidity · "+x.liquidityPositions.positions+" positions observed · "+x.liquidityPositions.outOfRange+" out of range");
    return lines.join("\n") || "Wallet sources unavailable";
  }
  if(x.levels)return (x.symbol||"Options")+" · "+(x.source||"options")+" · "+Object.entries(x.levels).filter(([k,v])=>["callWall","putWall","gammaFlip","flip"].includes(k) && typeof v==="number").map(([k,v])=>(k==="flip"?"gammaFlip":k)+" "+v).join(" · ");
  const out = x as unknown as { asset?: string; horizons?: Record<"4"|"24", { up: number; flat: number; down: number; paperSide?: number|null }> };
  if(out.horizons?.["4"] && out.horizons?.["24"]) {
    const fmtH = (h: "4"|"24") => `${h}h up ${pct(100*out.horizons![h].up)} · flat ${pct(100*out.horizons![h].flat)} · down ${pct(100*out.horizons![h].down)}`;
    return `${out.asset || "Market"} · ${fmtH("4")} / ${fmtH("24")}`;
  }
  if(x.slot!=null)return "Solana slot "+x.slot.toLocaleString("en-US")+" · "+(x.launched1h??0)+" tokens launched in the past hour";
  return "No measured observation";
}
export function describeDecision(data:unknown,scope:string){
  const x=data as View;
  if(x.requires)return x.requires;
  if(x.markets)return [x.instrument+" across Everytick",...Object.entries(x.markets).map(([k,v])=>(title[k]||k)+" · "+short(v,k))].join("\n");
  const a=x.assessment;
  if(a)return [forecast(a),x.historySource||x.source,a.asOf?new Date(a.asOf*1000).toISOString():"",a.evaluation?"Held out "+a.evaluation.n+" · Brier "+a.evaluation.brier.toFixed(3)+" · base rate "+a.evaluation.baseBrier.toFixed(3):a.labelled+" labelled observations"].filter(Boolean).join("\n");
  if(x.rows?.some(r=>r.unit))return x.rows.map(r=>rate(r)+" · "+r.id).join("\n");
  return short(x,scope);
}
