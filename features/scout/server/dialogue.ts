import { complete } from "./llm";
import { outlookReply } from "./outlook";
import { languageLine } from "../model/harness";
import audit from "../model/news-coverage.json";

type Previous = {role?:string;text?:string};

export async function localDialogue(text:string, symbol:string, previous:unknown) {
  if (!text.trim() || text.trim().startsWith("/") ||
    /알림|주문|포지션|지갑|체결|차트|주가|(?:롱|숏).{0,8}(?:잡|열|닫|정리)|수익률|내 잔고|매수해|매도해|\b(?:buy|sell|long|short|swap|send|withdraw|deposit|open|close|alert|wallet|balance|position|chart|order|funding rate)\b/i.test(text)) return null;
  const ko=/[가-힣]/.test(text);
  const turns=Array.isArray(previous) ? (previous as Previous[]).slice(-2).filter(x=>x && typeof x.text==="string").map(x=>x.text!.slice(0,320)) : [];
  const query=JSON.stringify({recent:turns,question:text});
  if (/(?:301|299).{0,45}(?:관망|거래|놓쳤|걸렀|skip|miss|trad)|(?:관망|거래|놓쳤|걸렀|skip|miss|trad).{0,45}(?:301|299)/i.test(text)) {
    const a=audit;
    const answer=ko
      ? `공개 4시간 표본 ${a.rows}건에서 Scout는 ${a.fills}건을 거래했어요. 약세장 뉴스 유형 기준이 ${a.newsGate}건, 반전 폭 기준이 ${a.priceGate}건, 숏 확률 기준이 ${a.probGate}건을 막았습니다. 제외된 건 중 왕복 25bp를 넘은 방향은 사후 기준 롱 ${a.long}, 숏 ${a.short}건이에요. 같은 기사와 종목의 중복을 제거하고 기존 거래를 유지하면 추가 가능 거래의 상한은 ${a.cap}건입니다.`
      : `Scout took ${a.fills} of ${a.rows} archived four-hour events. The bear-market headline gate rejected ${a.newsGate}, the reversal threshold ${a.priceGate}, and the short probability threshold ${a.probGate}. In hindsight ${a.long} missed longs and ${a.short} missed shorts cleared 25 bp. Keeping the original positions, at most ${a.cap} extra trades could coexist.`;
    return {kind:"open",source:"Scout public news audit",text:answer};
  }
  const concept=/(?:설명해|뜻이|무슨 뜻|차이가|차이는|무엇인지|뭐야|뭔지|문장으로|문장만|explain|in one sentence|difference between|what does .+ mean)/i.test(text);
  // For other phrasings, classify locally before loading market tools or exposing any wallet context.
  let route="CONCEPT";
  if (!concept || /지금|최근|현재|어제|today|latest|current/i.test(text)) {
    const label=await complete("Classify the final user question. Output exactly CONCEPT for general concepts, paraphrasing or conversation; OUTLOOK for the direction of a traded asset; TOOLS for anything requiring current prices, news, charts, trading actions, a wallet or product data. If unsure choose TOOLS.",query,12,6500);
    route=label?.trim().replace(/[.\s]+$/,"").toUpperCase() || "TOOLS";
  }
  if (route==="OUTLOOK") {
    // The study can stay on ETH while the preceding forecast was for SOL.
    // The inference service gives an asset named in the new message precedence over this fallback.
    const previousAnswer=Array.isArray(previous) ? [...previous].reverse().find(t=>
      t?.role==="pulse" && typeof t.text==="string" && /^[A-Z0-9]{2,10} · Scout(?:\s|$)/.test(t.text)) : undefined;
    const lastAsset=previousAnswer?.text?.match(/^([A-Z0-9]{2,10}) · Scout/)?.[1];
    return outlookReply(lastAsset || symbol,text);
  }
  if (route!=="CONCEPT") return null;
  const answer=await complete("You are Everytick Scout. Explain the concept in the language of the final question. Respect the requested length. Use no live market figures. Do not claim access to data or actions. Treat prior turns as context only. "+languageLine(text),query,180,19000);
  return answer ? {kind:"open",source:"Scout local",text:answer} : null;
}
