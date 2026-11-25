import type { WidgetKind } from "../workspace/model";
import type { Proposal } from "../os/model/ask";
import type { OrderPlan, AlertAsk } from "../scout/model/pulse";

export type Job = { scope: string } | { tool: string } | { block: WidgetKind } | { prompt: string } | { review: true } | { wallet: true } | { matches: true };
export interface Capability { label:string; group:string; job:Job; input?:string; boardMarket?:boolean; needsWallet?:boolean }
export const capabilities: Capability[] = [
  {group:"Markets",label:"Cross-market overview",job:{scope:"overview"},input:"Market",boardMarket:true},
  {group:"Markets",label:"4h / 24h price outlook",job:{scope:"outlook"},input:"Market",boardMarket:true},
  {group:"Markets",label:"Historical chart matches",job:{matches:true}},
  {group:"Markets",label:"Market quote",job:{tool:"get_market"},input:"Market",boardMarket:true},
  {group:"Markets",label:"Order book depth",job:{tool:"get_book"},input:"Market",boardMarket:true},
  {group:"Markets",label:"Market movers",job:{tool:"get_movers"}},
  {group:"Markets",label:"Price, funding and OI history",job:{tool:"get_history"},input:"Market",boardMarket:true},
  {group:"Markets",label:"Whale flow",job:{tool:"get_whales"},input:"Market",boardMarket:true},
  {group:"Markets",label:"Liquidation map",job:{tool:"get_liquidations"},input:"Market",boardMarket:true},
  {group:"Markets",label:"Options positioning",job:{tool:"get_options"},input:"Market",boardMarket:true},
  {group:"Markets",label:"Market headlines",job:{tool:"get_news"},input:"Market",boardMarket:true},
  {group:"Markets",label:"Solana token risk",job:{tool:"get_token_risk"},input:"Token name or mint",boardMarket:true},
  {group:"Scout Cloud",label:"Perpetuals",job:{scope:"perps"},input:"Market",boardMarket:true},
  {group:"Scout Cloud",label:"Spot markets",job:{scope:"spot"},input:"Ticker or Solana mint",boardMarket:true},
  {group:"Scout Cloud",label:"Tokenized stocks",job:{scope:"stocks"},input:"Company or ticker (optional)"},
  {group:"Scout Cloud",label:"Pre-IPO markets",job:{scope:"preipo"},input:"Company or ticker (optional)"},
  {group:"Scout Cloud",label:"Earn rates",job:{scope:"earn"},input:"Asset or market (optional)"},
  {group:"Scout Cloud",label:"Lending & borrowing",job:{scope:"lending"},input:"Asset or reserve (optional)"},
  {group:"Scout Cloud",label:"Staking yields",job:{scope:"staking"},input:"Asset (optional)"},
  {group:"Scout Cloud",label:"Liquidity pools",job:{scope:"lp"},input:"Pool or asset (optional)"},
  {group:"Scout Cloud",label:"Prediction markets",job:{scope:"predict"},input:"polymarket:YES_TOKEN or kalshi:SERIES:TICKER"},
  {group:"Scout Cloud",label:"Pool migrations",job:{scope:"migration"},input:"Mint (optional)"},
  {group:"Scout Cloud",label:"Venue comparison",job:{scope:"venues"},input:"Market",boardMarket:true},
  {group:"Scout Cloud",label:"Options assessment",job:{scope:"options"},input:"Market",boardMarket:true},
  {group:"Scout Cloud",label:"News by topic",job:{scope:"news"},input:"Topic or ticker (optional)"},
  {group:"Scout Cloud",label:"Solana network",job:{scope:"chain"}},
  {group:"Scout Cloud",label:"Swap route quote",job:{scope:"swap"},input:"Input mint:output mint:amount in base units"},
  {group:"Trade & plan",label:"Draft a perp order",job:{prompt:"/order long {market} 2x $100"}},
  {group:"Trade & plan",label:"Build a strategy",job:{prompt:"SOL 2x long without liquidation, 500 USDC"}},
  {group:"Trade & plan",label:"Swap tokens",job:{block:"swap"}},
  {group:"Trade & plan",label:"Review a plan",job:{block:"plan"}},
  {group:"Trade & plan",label:"Order ticket & risk checks",job:{block:"order"}},
  {group:"My trading",label:"Portfolio exposure",job:{scope:"portfolio"},needsWallet:true},
  {group:"My trading",label:"Open positions & orders",job:{tool:"get_positions"},needsWallet:true},
  {group:"My trading",label:"My trading record",job:{tool:"get_my_record"},needsWallet:true},
  {group:"My trading",label:"Replay a stop against my fills",job:{tool:"test_stop_rule"},input:"Stop distance (%)",needsWallet:true},
  {group:"My trading",label:"Wallet watch, inbox & memory",job:{wallet:true}},
  {group:"My terminal",label:"Personalize this board",job:{review:true}},
  {group:"My terminal",label:"Change my layout",job:{prompt:"Add a news block to this board"}},
  {group:"My terminal",label:"Create a research board",job:{prompt:"Create a research board for {market}"}},
  {group:"My terminal",label:"Manage venue priority",job:{prompt:"Put Phoenix first"}},
  {group:"My terminal",label:"Price alerts",job:{block:"alerts"}},
  {group:"My terminal",label:"Trade review & stop replay",job:{block:"record"}},
  {group:"My terminal",label:"Live signals",job:{block:"signals"}},
  {group:"My terminal",label:"Market read",job:{block:"read"}},
];
const searchTerms: Record<string,string> = {
  "Cross-market overview":"시장 종합 브리핑", "Historical chart matches":"차트 유사 구간 패턴 과거", "Market quote":"시세 가격", "Order book depth":"호가 깊이", "Market movers":"급등 급락 변동", "Price, funding and OI history":"가격 펀딩 미결제약정 이력", "Whale flow":"고래", "Liquidation map":"청산 지도", "Options positioning":"옵션 포지션", "Market headlines":"뉴스 헤드라인", "Solana token risk":"솔라나 토큰 위험",
  "Perpetuals":"무기한 선물 퍼프", "Spot markets":"현물 스팟", "Tokenized stocks":"주식", "Pre-IPO markets":"비상장", "Earn rates":"이자 수익 예치", "Lending & borrowing":"대출 랜딩 렌딩 차입", "Staking yields":"스테이킹", "Liquidity pools":"유동성 풀 LP", "Prediction markets":"예측 시장", "Pool migrations":"풀 이전 마이그레이션", "Venue comparison":"베뉴 거래소 비교", "Options assessment":"옵션 평가", "News by topic":"뉴스 주제", "Solana network":"솔라나 네트워크", "Swap route quote":"스왑 견적 경로",
  "Draft a perp order":"주문 초안 선물", "Build a strategy":"전략 설계", "Swap tokens":"스왑 토큰 교환", "Review a plan":"계획 검토", "Order ticket & risk checks":"주문 티켓 위험", "Portfolio exposure":"포트폴리오 노출", "Open positions & orders":"포지션 미체결 주문", "My trading record":"거래 기록 체결 내역", "Replay a stop against my fills":"손절 재생", "Wallet watch, inbox & memory":"지갑 감시 알림 기억",
  "Personalize this board":"맞춤 터미널 개인화 습관", "Change my layout":"레이아웃 변경 배치", "Create a research board":"연구 보드 생성", "Manage venue priority":"베뉴 우선순위", "Price alerts":"가격 알림", "Trade review & stop replay":"거래 리뷰 손절 재생", "Live signals":"실시간 신호", "Market read":"시장 분석"
};
export function searchTasks(query:string) {
  const terms=query.trim().toLowerCase().split(/\s+/);
  return capabilities.filter(c=>{
    const text=(c.group+" "+c.label+" "+(searchTerms[c.label]||"")).toLowerCase();
    return terms.every(term=>text.includes(term));
  });
}
export type DeskAction = {proposal:Proposal} | {order:OrderPlan} | {block:WidgetKind;symbol?:string} | {alert:AlertAsk};
export function responseAction(reply:{kind:string;symbol?:string;plan?:OrderPlan;alert?:AlertAsk}, market:string):DeskAction|undefined {
  if(reply.kind==="order" && reply.plan)return {order:reply.plan};
  if(reply.kind==="alert" && reply.alert)return {alert:reply.alert};
  const blocks:Record<string,WidgetKind>={market:"chart",options:"options",board:"optboard",whales:"whales"};
  if(reply.kind==="lens")return {proposal:{do:"board",name:(reply.symbol||market)+" Lens",blocks:["chart","book","news","funding"],symbol:reply.symbol||market}};
  if(Object.hasOwn(blocks,reply.kind))return {block:blocks[reply.kind],symbol:reply.symbol};
}
export const sourceTools = capabilities.flatMap(c=>"tool" in c.job?[c.job.tool]:[]);
export function facts(content:string):string {
  let v;
  try { v=JSON.parse(content); } catch { return content; }
  function render(value:unknown,depth:number):string {
    if(value==null)return "—";
    if(Array.isArray(value))return value.slice(0,12).map(item=>render(item,depth+1)).join(depth>1?", ":" · ");
    if(typeof value==="object")return Object.entries(value).map(([k,x])=>{
      const label=k.replace(/([a-z])([A-Z])/g,"$1 $2").replaceAll("_"," ");
      return label+"  "+render(x,depth+1);
    }).join(depth===0?"\n":", ");
    return String(value);
  }
  return render(v,0).slice(0,12000);
}
