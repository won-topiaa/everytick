/**
 * What the trader asked the terminal to change about itself, read from a sentence. Pure and rule-based: a change
 * to the terminal must be exact and the same every time, so it is not left to a language model. Anything that is
 * not such a change is a question about markets and goes to the agent on the server (/api/agent).
 *
 * The answer is a proposal: the shell shows it in words and changes nothing until the trader accepts it.
 */
import type { WidgetKind } from "../../workspace/model.ts";

export type Proposal =
  | { do: "add"; block: WidgetKind; symbol?: string }
  | { do: "remove"; block: WidgetKind }
  | { do: "venue-first"; venue: string }
  | { do: "venue-on" | "venue-off"; venue: string }
  | { do: "look"; look: "night" | "day" }
  /** a market named and nothing else ("NVDA", "open hype"): the board goes to it; a mint address: the token opens */
  | { do: "go"; symbol: string }
  | { do: "token"; mint: string }
  /** a wallet asked for by its address ("wallet 7xKX…") or by the name the trader gave it: the Wallet block shows it */
  | { do: "wallet"; address: string; name?: string }
  /** a new board made for a purpose: its name and its blocks in order, for one market when one was named */
  | { do: "board"; name: string; blocks: WidgetKind[]; symbol?: string; shape?: "trade" };

/** Boards for a purpose. The lists are ours: what a trader doing that keeps in view, most used first. */
const GOALS: [RegExp, string, WidgetKind[], "trade"?][] = [
  [/lens|overview|한눈|개요/i, "Lens", ["chart", "read", "signals", "whales", "book", "news"]],
  [/scalp|스캘핑|단타/i, "Scalp", ["chart", "book", "order", "positions", "signals"], "trade"],
  [/swing|research|리서치|스윙|분석/i, "Research", ["chart", "signals", "options", "news", "releases", "note"]],
  [/whale|고래|smart money|copy/i, "Whales", ["whales", "liq", "signals", "wallet", "chart"]],
  [/macro|매크로|cpi|fomc|지표/i, "Macro", ["releases", "news", "chart", "signals", "funding"]],
  [/option|gamma|옵션|감마/i, "Options", ["chart", "options", "signals", "liq", "order"]],
];
/** The boards for a purpose, by a name the agent can choose (features/os/model/review.ts). */
export const GOAL_BOARDS: { id: string; name: string; blocks: WidgetKind[]; shape?: "trade" }[] = GOALS.map(([, name, blocks, shape]) => ({ id: name.toLowerCase(), name, blocks, ...(shape ? { shape } : {}) }));
const MAKE = /\b(make|build|create|set ?up|setup|new|give me|i want|need)\b|만들어|세팅|셋업|짜줘|구성/i;
const BOARD = /\b(board|layout|workspace|terminal|setup|set ?up|screen)\b|보드|화면|세팅|셋업|레이아웃/i;

/** how people name a block (English and Korean); the first that matches wins, so the longer names come first */
const BLOCKS: [RegExp, WidgetKind][] = [
  [/agent workspace|scout workspace|에이전트\s*(블록|워크스페이스)|스카우트\s*워크스페이스/i, "agent"],
  [/scout\s*read|ai\s*(read|analysis|take|summary)|analysis|analyst|분석|요약/i, "read"],
  [/maker|market\s*mak|메이커|마켓\s*메이/i, "maker"],
  [/options?\s*board|옵션\s*보드/i, "optboard"],
  [/(token\s*)?risk|audit|rug|위험|러그|감사/i, "risk"],
  [/price\s*alerts?|alerts?|알림|알람/i, "alerts"],
  [/all\s*(perp\s*)?markets|screener|전체\s*마켓|스크리너/i, "markets"],
  [/stocks?\s*(list|block)|stock\s*cards|주식\s*목록|종목\s*목록/i, "stocks"],
  [/large\s*trades|token\s*tape|대량\s*체결/i, "trades"],
  [/my\s*record|trade\s*(journal|record|stats)|win\s*rate|매매\s*일지|내\s*기록|승률/i, "record"],
  [/account\s*summary|portfolio\s*summary|\bbalance\b|\bequity\b|잔고|계좌/i, "summary"],
  [/\bearn\b|\blend(ing)?\b|\bborrow\b|\byield\b|예치|대출|이자/i, "earn"],
  [/\bpoints\b|\brewards?\b|leaderboard|포인트|리워드/i, "points"],
  [/\breferrals?\b|\binvite\b|추천인|초대|레퍼럴/i, "referral"],
  [/activity|buyers|sellers|활동/i, "activity"],
  [/signals?|alerts? feed|what changed|시그널|신호/i, "signals"],
  [/options?(\s*levels?)?|gamma|call wall|put wall|옵션|감마/i, "options"],
  [/provide liquidity|\blp\b|liquidity provid|earn fees|유동성 공급|lp 하기/i, "lp"],
  [/trader feed|\btraders?\b|followed wallets|트레이더|팔로우한? 지갑/i, "traders"],
  [/new pools?|liquidity (discovery|feed)|\brugs?\b|러그|새 풀|유동성 (발견|피드)/i, "liquidity"],
  [/liq(uidation)?s?(?!uidity)\s*(map|heat ?map|levels?)?|청산\s*(맵|지도|레벨)?/i, "liq"],
  [/order\s*book|book|depth|오더\s*북|호가(창)?/i, "book"],
  [/(order\s*)?ticket|order\s*(form|entry|block)|주문\s*(창|블록)?/i, "order"],
  [/positions?|포지션/i, "positions"],
  [/whales?|고래/i, "whales"],
  [/funding|펀딩/i, "funding"],
  [/movers?|gainers|losers|급등|급락/i, "movers"],
  [/news|headlines?|뉴스/i, "news"],
  [/releases?|calendar|macro|cpi|fomc|jobs|경제\s*(지표|일정|캘린더)|매크로/i, "releases"],
  [/launch(es)?|new tokens?|런치|신규\s*토큰/i, "tokens"],
  [/swap|스왑/i, "swap"],
  [/compare|비교/i, "compare"],
  [/tokenomics|토크노믹스/i, "tokenomics"],
  [/company|earnings|filings?|실적|기업/i, "company"],
  [/holders?|홀더|보유자|bubble ?maps?|버블/i, "holders"],
  [/pools?|liquidity|유동성|풀/i, "pools"],
  [/wallet|지갑/i, "wallet"],
  [/notes?|memo|메모|노트/i, "note"],
  [/chart|차트/i, "chart"],
];
const VENUE_NAMES: [RegExp, string][] = [[/phoenix|피닉스/i, "phoenix"], [/jup(iter)?(\s*perps)?|주피터|쥬피터/i, "jupiter"], [/gmx/i, "gmx"]];

const ADD = /\b(add|show|open|put|give me|bring|need|want)\b|추가|넣어|보여|띄워|열어/i;
const REMOVE = /\b(remove|delete|close|hide|drop|get rid of)\b|빼|지워|삭제|없애|닫아|숨겨/i;
const FIRST = /\b(first|top|prefer|default|priority)\b|먼저|우선|첫|기본/i;
const OFF = /\b(off|disable)\b|꺼|끄|비활성/i;
const ON = /\b(turn|switch)\b.*\bon\b|\benable\b|켜|활성/i;

export function propose(text: string, symbols: string[], wallets: { address: string; name: string }[] = []): Proposal | null {
  const t = text.trim();
  // a wallet: the word and an address, or the name the trader gave one (alone, or after the word)
  const asked = /^(?:wallet|지갑)\s+(.+)$|^(.+?)\s+(?:wallet|지갑)$/i.exec(t), who = (asked?.[1] || asked?.[2] || "").trim();
  if (who && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(who)) return { do: "wallet", address: who };
  const named = wallets.find((w) => w.name && (w.name.toLowerCase() === t.toLowerCase() || (who && w.name.toLowerCase() === who.toLowerCase())));
  if (named && !symbols.some((x) => x.toUpperCase() === t.toUpperCase())) return { do: "wallet", address: named.address, name: named.name };
  if (!t || t.length > 160 || /\?\s*$/.test(t) && !ADD.test(t)) return null;
  if (/\b(day|light)\s*(mode|theme|appearance)?\b|밝은|라이트|낮/i.test(t) && /\b(mode|theme|appearance|switch|use|go)\b|테마|모드|바꿔|로/i.test(t)) return { do: "look", look: "day" };
  if (/\b(night|dark)\s*(mode|theme|appearance)?\b|어두운|다크|밤/i.test(t) && /\b(mode|theme|appearance|switch|use|go)\b|테마|모드|바꿔|로/i.test(t)) return { do: "look", look: "night" };
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(t)) return { do: "token", mint: t };
  const words = t.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const symbol = symbols.find((s) => words.includes(s.toUpperCase()));
  // a market's name alone, or with a word for going there: that is where the trader wants to be
  const bare = /^(?:(?:open|show|go to|goto|trade)\s+)?([A-Za-z0-9:._-]{1,15})$/i.exec(t);
  if (bare) { const hit = symbols.find((s) => s.toUpperCase() === bare[1].toUpperCase()); if (hit) return { do: "go", symbol: hit }; }
  // a board for a purpose: "set up a board for scalping SOL", "고래 추적 보드 만들어줘"
  if (MAKE.test(t) && BOARD.test(t)) {
    const goal = GOALS.find(([re]) => re.test(t));
    if (goal) return { do: "board", name: (symbol ? symbol + " " : "") + goal[1].toLowerCase().replace(/^./, (c) => (symbol ? c : c.toUpperCase())), blocks: goal[2], ...(symbol ? { symbol } : {}), ...(goal[3] ? { shape: goal[3] } : {}) };
  }
  const venue = VENUE_NAMES.find(([re]) => re.test(t))?.[1];
  // a venue is named and no block is being added: the sentence is about the venue
  if (venue && !ADD.test(t.replace(/put\b/i, ""))) {
    if (OFF.test(t)) return { do: "venue-off", venue };
    if (ON.test(t) && !FIRST.test(t)) return { do: "venue-on", venue };
    if (FIRST.test(t)) return { do: "venue-first", venue };
  }
  const block = BLOCKS.find(([re]) => re.test(t))?.[1];
  if (!block) return null;
  if (REMOVE.test(t)) return { do: "remove", block };
  if (!ADD.test(t)) return null;
  // the market it is for, when one is named: a whole word that is a listed symbol
  return symbol ? { do: "add", block, symbol } : { do: "add", block };
}

/** The proposal in words, as the trader will read it before accepting. */
export function inWords(p: Proposal, title: (k: WidgetKind) => string, venueName: (id: string) => string): string {
  switch (p.do) {
    case "add": return "Add a " + title(p.block) + " block" + (p.symbol ? " for " + p.symbol : "") + " to this board.";
    case "remove": return "Remove the " + title(p.block) + " block from this board.";
    case "venue-first": return "Put " + venueName(p.venue) + " first: orders open there when it lists the market.";
    case "venue-off": return "Turn " + venueName(p.venue) + " off: no order goes there until you turn it on.";
    case "venue-on": return "Turn " + venueName(p.venue) + " on.";
    case "go": return "Showing " + p.symbol + " on this board.";
    case "token": return "Opening the token " + p.mint.slice(0, 4) + "…" + p.mint.slice(-4) + ".";
    case "wallet": return "Showing the wallet " + (p.name ? p.name : p.address.slice(0, 4) + "…" + p.address.slice(-4)) + ".";
    case "look": return "Switch to the " + p.look + " appearance.";
    case "board": return "Make a new board \"" + p.name + "\"" + (p.symbol ? " on " + p.symbol : "") + ": " + p.blocks.map(title).join(", ") + ". Your other boards stay as they are.";
  }
}
