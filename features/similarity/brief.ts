import type { Report } from "./search";
import { FRAMES, mintPattern } from "./model.ts";
export function describeMatches(r:Report,ko:boolean,rank=0){
  const date=(t:number)=>new Date(t*1000).toISOString().slice(0,16).replace("T"," ");
  const number=(x:number)=>(x>0?"+":"")+x.toFixed(2)+"%";
  if(!r.matches.length&&r.status==="no_close_shape")return ko?`${r.symbol} ${r.timeframe}에서 모양이 충분히 닮은 과거 구간이 없습니다(모양 점수 ${r.shape_floor?.toFixed(2)} 이상). 봉 ${r.coverage[0]?.bars??0}개를 살폈습니다.`:`No past window of ${r.symbol} ${r.timeframe} is close enough in shape (shape fit ${r.shape_floor?.toFixed(2)} or more) among ${r.coverage[0]?.bars??0} bars.`;
  if(!r.matches.length)return ko?`${r.symbol} ${r.timeframe}에서 비교할 수 있는 마감 봉 이력이 부족합니다. 확보한 봉은 ${r.coverage[0]?.bars??0}개입니다.`:`There is insufficient closed candle history for ${r.symbol} ${r.timeframe} (${r.coverage[0]?.bars??0} bars available).`;
  const index=Number.isInteger(rank) && rank>=0 && rank<r.matches.length ? rank : 0;
  const m=r.matches[index],stats=Object.entries(r.summary_stats).map(([h,v])=>ko?
    `${h}봉 뒤 ${v.up_count}/${v.sample_count}회 상승, 평균 ${number(v.avg_return_pct)}, 중앙값 ${number(v.median_return_pct)}, 평균 종가 낙폭 ${number(v.avg_close_drawdown_pct)}`:
    `After ${h} bars, ${v.up_count}/${v.sample_count} rose. Mean ${number(v.avg_return_pct)}, median ${number(v.median_return_pct)}, mean close drawdown ${number(v.avg_close_drawdown_pct)}.`);
  const through=date((r.query_end??0)+FRAMES[r.timeframe]);
  const dates=r.matches.slice(0,3).map(x=>`${x.symbol} ${date(x.end_time)} UTC (${x.score.toFixed(2)})`).join(", ");
  const outcome=Object.entries(m.outcomes).map(([h,v])=>ko?h+"봉 "+number(v.return_pct):h+" bars "+number(v.return_pct)).join(", ");
  const selected=ko?`선택한 사례 #${index+1}은 ${m.symbol} ${date(m.end_time)} UTC이며 이후 변화는 ${outcome}입니다.`:`Selected case #${index+1}: ${m.symbol} at ${date(m.end_time)} UTC. Subsequent moves: ${outcome}.`;
  const diff=m.furthest.join(", "),near=m.closest.join(", ");
  return ko?[`${through} UTC 마감 기준, 과거 구간 ${r.matches.length}개. 유사도 점수 순으로 ${dates}.`,selected,...stats,`선택한 구간에서 가까운 지표는 ${near||"뚜렷하지 않음"}, 차이가 큰 지표는 ${diff||"설정 기준 이내"}입니다. 수익률은 해당 과거 사례의 비용 차감 전 가격 변화입니다.`].join(" "):
    [`${r.matches.length} historical matches through ${through} UTC. Closest by score: ${dates}.`,selected,...stats,`Closest features for this case: ${near||"none within threshold"}. Largest differences: ${diff||"none above threshold"}. Returns are before costs.`].join(" ");
}
export function similarityIntent(text:string,focus:string,symbols:string[]){
  if(!/(similar (?:past |historical )?(?:chart|period|pattern|market|regime)|historical (?:match|analogue|analog)|chart match|fractal|프[렉랙]탈|유사\s*(?:구간|차트|패턴)|비슷한\s*(?:과거|구간|차트|패턴)|과거.{0,12}비슷)/i.test(text))return null;
  const tickerTokens=text.match(/[A-Za-z0-9._-]+/g)||[], mint=tickerTokens.find(t=>mintPattern.test(t));
  const known=tickerTokens.map(t=>symbols.find(s=>s.toUpperCase()===t.toUpperCase())).find(Boolean);
  const explicit=tickerTokens.find(t=>/^[A-Z][A-Z0-9._-]{1,15}$/.test(t)&&!["USD","USDT","RSI","AI","DTW","MACD","EMA","SMA"].includes(t));
  const frame=/(\d+)\s*(seconds?|minutes?|hours?|days?|[smhd](?![a-z])|초|분|시간|일)/i.exec(text);
  const unit=frame?.[2].toLowerCase();const suffix=unit && (/^(초|s)/.test(unit)?"s":/^(분|m)/.test(unit)?"m":/^(시간|h)/.test(unit)?"h":"d");
  return {symbol:mint||known||explicit||focus,market_type:mint?"spot":"market",timeframe:frame?frame[1]+suffix:"4h",window_size:Number(/(30|60|120)\s*(?:bars?|봉)/i.exec(text)?.[1]||60)};
}
