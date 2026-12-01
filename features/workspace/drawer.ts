/**
 * The list a trader adds a block from: its groups, and finding a block by what a trader would call it.
 * Pure: features/workspace/Drawer.tsx draws it.
 */
import { WIDGETS, type WidgetKind } from "./model.ts";

export const GROUPS: { id: string; title: string; kinds: WidgetKind[] }[] = [
  { id: "trade", title: "Trade", kinds: ["chart", "order", "positions", "movers", "alerts"] },
  { id: "flow", title: "Predict & Flow", kinds: ["predict", "signals", "news", "newsfront", "wallet", "talk"] },
  { id: "tokens", title: "Tokens", kinds: ["tokens", "liquidity", "token", "swap", "risk", "activity", "trades", "about", "holders", "pools", "lp"] },
  { id: "research", title: "Research", kinds: ["stocks", "compare", "tokenomics", "company", "releases"] },
  { id: "yours", title: "Lego & Yours", kinds: ["lego", "habits", "plan", "summary", "earn", "lpyields", "points", "referral", "note"] },
];

/** Other words for a block, the ones its title and line do not hold (English and Korean). */
const ALSO: Partial<Record<WidgetKind, string>> = {
  chart: "candles price graph tradingview 차트 캔들",
  order: "trade buy sell long short leverage spot prime 주문 롱 숏 레버리지",
  positions: "pnl profit open prime cross margin portfolio 포지션 손익 담보",
  lego: "money lego recipe compose strategy 0.xyz yield hedge 머니레고 전략 레시피",
  habits: "spend own roundup coffee habits savings consumer 소비 습관 적립 라운드업",
  funding: "rate carry apr 펀딩 펀비",
  movers: "gainers losers top change 급등 급락 상승 하락",
  stocks: "equities shares companies sectors earnings xstocks pre-ipo 주식 종목 실적",
  markets: "screener table all perps list volume open interest 마켓 전체 스크리너",
  alerts: "price alert notify reminder 알림 가격 알람",
  trades: "tape prints big buys sells whales 체결 대량 테이프",
  plan: "plan intent goal strategy undo legs money lego 계획 의도 전략 되돌리기",
  summary: "portfolio balance equity collateral holdings exposure 계좌 포트폴리오 잔고",
  earn: "lend borrow yield apy deposit interest 이자 예치 대출 수익",
  talk: "community discussion forum comments chat posts opinions board 커뮤니티 토론 종목토론 게시판 댓글 의견",
  lpyields: "lp liquidity pool yield farm farming apy apr fees incentives raydium orca kamino meteora 일드파밍 유동성 풀 이자 수익률 파밍",
  newsfront: "news front page headlines top stories today lead sections bitcoin ethereum solana stocks policy 뉴스 헤드라인 주요뉴스 속보",
  predict: "prediction markets polymarket kalshi bet odds event sports election 예측 예측시장 베팅 확률 스포츠",
  points: "rewards rank leaderboard season 포인트 리워드 순위",
  referral: "invite link code friends 추천 초대 레퍼럴",
  maker: "market making quotes liquidity provide vault 메이커 마켓메이킹",
  optboard: "options chain all markets gamma walls 옵션 보드",
  risk: "audit rug safe insiders bundle sniper score 위험 러그 감사",
  activity: "buyers sellers trades traders flow 활동 매수 매도",
  signals: "alerts changes feed 시그널 신호 알림",
  whales: "smart money large traders accounts 고래",
  liq: "liquidations heatmap levels 청산 청산맵",
  options: "gamma gex call put wall max pain iv 옵션 감마",
  news: "headlines stories 뉴스 기사",
  wallet: "address follow copy track pnl 지갑 주소 추적",
  traders: "trader feed follow wallets smart money copy kol 트레이더 피드 지갑 추적 팔로우",
  liquidity: "new pools lp added pulled rug liquidity discovery 유동성 새 풀 러그 빠짐",
  tokens: "new pairs launches pump memecoins migrated trenches 신규 런치 밈코인",
  token: "coin memecoin mint risk 토큰 코인",
  swap: "buy sell spot limit jupiter 스왑 매수 매도 현물",
  about: "issuer mint authority freeze verified 발행 발행자",
  holders: "top wallets concentration distribution 홀더 보유자",
  pools: "liquidity dex depth slippage 유동성 풀",
  lp: "meteora dlmm earn fees yield farm 유동성 공급 수익",
  compare: "versus vs side by side valuation 비교",
  tokenomics: "supply float unlocks insiders fdv tvl 토크노믹스 공급",
  company: "stock earnings revenue filings sec pe 기업 실적 주식",
  releases: "calendar macro cpi fomc jobs fed economic 경제 지표 일정 매크로",
  note: "memo text plan levels 메모 노트",
};

const fold = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * The blocks to show, in the list's order: those of one group (or all), that match what was typed. A block
 * matches when every typed word is the start of a word in its name, or is found in its line or its other words.
 * A name that starts with what was typed comes first.
 */
export function findBlocks(query: string, group: string | null = null): WidgetKind[] {
  const all = GROUPS.filter((g) => !group || g.id === group).flatMap((g) => g.kinds);
  const words = fold(query).split(" ").filter(Boolean);
  if (!words.length) return all;
  const scored: [WidgetKind, number][] = [];
  for (const kind of all) {
    const spec = WIDGETS[kind];
    const title = fold(spec.title), hay = title + " " + fold(spec.blurb) + " " + fold(ALSO[kind] || "");
    if (!words.every((w) => hay.includes(w))) continue;
    const whole = fold(query);
    const rank = title.startsWith(whole) ? 0 : title.split(" ").some((t) => t.startsWith(words[0])) ? 1 : 2;
    scored.push([kind, rank]);
  }
  return scored.sort((a, b) => a[1] - b[1]).map(([k]) => k);
}

/** Which group a block is listed under. */
export function groupOf(kind: WidgetKind): string | null {
  return GROUPS.find((g) => g.kinds.includes(kind))?.id ?? null;
}

/** The row to move to from row `at` of `count` with an arrow key; stays inside the list. */
export function step(at: number, count: number, key: string): number {
  if (count <= 0) return -1;
  if (key === "ArrowDown") return Math.min(count - 1, at + 1);
  if (key === "ArrowUp") return Math.max(0, at - 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return Math.max(0, Math.min(count - 1, at));
}
