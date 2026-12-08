type Horizon = {up:number;flat:number;down:number;paperSide?:number|null;paperReason?:string};
type Outlook = {model:string;asset:string;asOf:number;headline:string;headlineSource:string;chain:string|null;
  chainDay:string|null;chartAt:number;horizons:Record<"4"|"24",Horizon>};
export function outlookIntent(text:string) {
  if (/알림.{0,8}(걸|설정)|주문.{0,8}(넣|작성)|(?:set|create) (?:an? )?(?:alert|order)/i.test(text)) return false;
  const nearTerm = /내일|오늘|다음날|하루 뒤|몇 시간 뒤|tomorrow|next (?:day|few hours)|in (?:four|24|4) hours/i.test(text);
  const direction = /어때|어떨|어떻게 (?:될|움직)|오를|내릴|상승|하락|횡보|방향|어디로|headed|higher|lower|bullish|bearish|look like/i.test(text);
  if (nearTerm && direction) return true;
  return /^\/scout\s+outlook\b/i.test(text) || /(?:up|상승).{0,16}(?:flat|보합|횡보).{0,16}(?:down|하락)/i.test(text) ||
    /(?:outlook|forecast|probabilit|odds|예측|전망|확률|headed (?:higher|lower)|오를까|내릴까|오를 가능성|방향성)/i.test(text) &&
    /(?:price|market|news|headline|on.?chain|4\s*(?:h|시간)|24\s*(?:h|시간)|btc|sol|eth|뉴스|가격|온체인|비트코인|솔라나|이더리움)/i.test(text);
}
const OUTLOOK_BASE = () => (process.env.SCOUT_OUTLOOK_URL || "http://127.0.0.1:3186").replace(/\/$/, "");
export const outlookScoreUrl = () => OUTLOOK_BASE() + "/score";
export async function getOutlook(asset:string,text=""):Promise<Outlook> {
  const res=await fetch(OUTLOOK_BASE()+"/forecast",{method:"POST",cache:"no-store",headers:{"content-type":"application/json"},
    body:JSON.stringify({asset,text:text.slice(0,4000)}),signal:AbortSignal.timeout(8000)});
  if(res.status===422)throw new RangeError("Unsupported market");
  if(!res.ok)throw Error("Scout outlook unavailable");
  return res.json() as Promise<Outlook>;
}
export function outlookText(r:Outlook,ko:boolean) {
  const p=(n:number)=>(n*100).toFixed(1)+"%";
  const rows=(["4","24"] as const).map(h=>{
    const v=r.horizons[h];
    return ko?h+"시간  상승 "+p(v.up)+" · 보합 "+p(v.flat)+" · 하락 "+p(v.down):h+"h  Up "+p(v.up)+" · Flat "+p(v.flat)+" · Down "+p(v.down);
  });
  const actions=(["4","24"] as const).map(h=>{
    const v=r.horizons[h];
    if(typeof v.paperSide!=="number") return "";
    const labels=ko?["숏","관망","롱"]:["Short","Wait","Long"];
    const reasons:Record<string,[string,string]>={
      bear_headline_not_confirmed:["약세장 뉴스 기준 미충족","bear-market headline filter"],
      bear_reversal_below_cut:["반전 폭 기준 미충족","reversal below threshold"],
      bear_impulse_below_cut:["약세장 하락 속도 기준 미충족","bear-market downward momentum below threshold"],
      direction_probability_below_cut:["방향 확률 기준 미충족","direction probability below threshold"],
      mixed_regime_no_entry:["혼조장 진입 기준 미충족","mixed-market entry criteria"],
      bull_entry_below_cut:["상승장 진입 기준 미충족","bull-market entry criteria"]};
    const detail=reasons[v.paperReason || ""]?.[ko?0:1];
    return h+(ko?"시간 모의 판단 ":"h paper ")+labels[v.paperSide+1]+(detail?" · "+detail:"");
  });
  return [r.asset+" · Scout",...rows,...actions,ko?"보합 범위 ±0.25%":"Flat range ±0.25%",r.headline,
    r.chainDay?r.chain+" TVL · "+r.chainDay:ko?"당시 체인 지표 없음":"Chain data unavailable",
    new Date(r.asOf).toISOString().slice(0,16).replace("T"," ")+" UTC"].filter(Boolean).join("\n");
}
export async function outlookReply(asset:string,text:string) {
  const ko=/[가-힣]/.test(text);
  try {const forecast=await getOutlook(asset,text);return {kind:"open",text:outlookText(forecast,ko),forecast};}
  catch(err){return {kind:"open",text:err instanceof RangeError?(ko?"이 종목은 Scout 방향 예측 지원 범위 밖이에요.":"Scout has no trained outlook for this market."):(ko?"최신 가격 자료 또는 예측 서비스를 확인할 수 없어요.":"Fresh price data or the forecast service is unavailable.")};}
}
