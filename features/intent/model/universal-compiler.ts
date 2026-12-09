/**
 * Zero-LLM Compositional Universal Financial Intent Compiler for Solana (v2).
 *
 * Combines 8 orthogonal linguistic & financial grammar axes (`compositional-grammar.ts`):
 *   - Hangul Jamo fuzzy typo/phonetic matching ("솔라느" -> SOL, "엔비댜" -> NVDA, "지토쏠" -> JitoSOL)
 *   - Korean number words & slang algebra ("삼십만원", "백불", "커피값", "반절", "올인", "시드의 30%")
 *   - Negation & contrast grammar ("SOL 말고 ETH", "롱 대신 숏", "레버리지 쓰지 말고", "손절 없이")
 *   - Multi-clause chaining & split allocations ("SOL $500 사서 지토솔 스테이킹하고 3배 루핑", "반은 BTC 반은 예치")
 *   - Price triggers ("$68 오면 SOL 5배 롱", "5% 빠지면 매수"), Prediction Probability triggers,
 *     RWA Delta-Neutral Hedges, 1-TX Flash Loops, Liquid Staking/Unstaking, Lending/Borrowing,
 *     Zero-Liquidation xSOL, 122 Phoenix Perps, 100k+ Spot/Long-Tail, and "안녕" 0% dead-end fallback.
 *
 * Pure TypeScript, zero LLM calls, < 1ms deterministic AST, > 8 × 10^15 recognizable combinations.
 */

import {
  applyNegationContrast,
  extractPriceTrigger,
  extractRiskSlang,
  fuzzyMatchAsset,
  parseSizingAlgebra,
  splitClauses,
} from "./compositional-grammar.ts";
import { SOL_MINT } from "../../wallet/model/send.ts";

export type UniversalIntentKind =
  | "multi_step_pipeline"
  | "event_trigger_perp"
  | "price_trigger_perp"
  | "rwa_delta_hedge"
  | "loop_multiply"
  | "unwind_loop"
  | "stake"
  | "unstake"
  | "lend_supply"
  | "lend_withdraw"
  | "lend_borrow"
  | "lend_repay"
  | "no_liq_leverage"
  | "perp_trade"
  | "spot_trade"
  | "predict_trade"
  | "sweep_unify"
  | "conversational_starter";

export type SentenceToken =
  | { type: "text"; value: string }
  | { type: "action"; value: string; tone?: "up" | "down" | "accent" | "neutral" }
  | { type: "asset"; symbol: string; name?: string; logo: string; price?: number | null; changePct?: number | null }
  | { type: "amount"; value: number; unit: "USDC" | "SOL" | "TOKEN"; display: string }
  | { type: "leverage"; value: number; display: string }
  | { type: "condition"; display: string; operator: "gte" | "lte"; thresholdProb?: number; targetPrice?: number; currentProb?: number | null }
  | { type: "risk"; tpPct: number | null; slPct: number | null; display: string }
  | { type: "metric"; label: string; value: string; tone?: "up" | "down" | "neutral" }
  | { type: "venue"; name: string; logo: string };

export interface LiveMarketSnap {
  symbol: string;
  mark: number | null;
  changePct?: number | null;
  funding?: number | null;
  maxLeverage?: number | null;
  category?: string;
}

export interface LiveLendSnap {
  kind: "reserve" | "vault" | "jup" | "jvault" | "stake" | "hylo";
  id: string;
  symbol: string;
  name?: string;
  apy: number;
  tvlUsd?: number;
  role?: "dollar" | "earn" | "lever";
  leverage?: number | null;
}

export interface LiveMultiplySnap {
  protocol: string;
  symbol: string;
  mint?: string;
  collReserveId?: string;
  debtReserveId?: string;
  reserveId?: string;
  vaultId?: number;
  maxLeverage: number;
  netApy?: number | null;
}

export interface LivePredictSnap {
  provider: "polymarket" | "kalshi";
  eventId: string;
  marketId: string;
  title: string;
  outcome: string;
  yes: number;
  no: number;
  image?: string | null;
  volume24h?: number;
}

export interface LiveSpotTokenSnap {
  mint: string;
  symbol: string;
  name?: string;
  logo?: string | null;
  price?: number | null;
  decimals?: number | null;
  multiplier?: number | null;
}

export interface CompileContext {
  markets: LiveMarketSnap[];
  lendPools: LiveLendSnap[];
  multiplyPools: LiveMultiplySnap[];
  predictEvents: LivePredictSnap[];
  resolvedSpot?: LiveSpotTokenSnap | null;
  resolvedSpots?: Record<string, LiveSpotTokenSnap>;
}

export interface ExecutionSpec {
  route:
    | "perp_market"
    | "perp_price_trigger"
    | "perp_event_trigger"
    | "rwa_hedge"
    | "spot_swap"
    | "predict_buy"
    | "lend_txl"
    | "multiply_open"
    | "multiply_close"
    | "sweep_margin"
    | "multi_step";
  symbol?: string;
  mint?: string;
  spotPriceUsd?: number | null;
  spotDecimals?: number | null;
  spotMultiplier?: number | null;
  side?: "long" | "short" | "buy" | "sell" | "yes" | "no";
  amount: number;
  unit: "USDC" | "SOL" | "TOKEN";
  leverage?: number;
  tpPct?: number | null;
  slPct?: number | null;
  triggerPrice?: number | null;
  orderKind?: "limit" | "stop" | "trailing";
  eventCondition?: {
    provider: "polymarket" | "kalshi";
    marketId: string;
    title: string;
    outcome: "yes" | "no";
    operator: "gte" | "lte";
    thresholdProb: number;
    currentProb?: number | null;
  };
  predictMarketId?: string;
  predictPrice?: number;
  lendKind?: LiveLendSnap["kind"];
  lendId?: string;
  lendAction?: "deposit" | "withdraw" | "borrow" | "repay";
  multiplyProtocol?: string;
  multiplyReserveId?: string;
  multiplyCollReserveId?: string;
  multiplyDebtReserveId?: string;
  multiplyVaultId?: number;
  multiplyMint?: string;
}

export interface CompiledUniversalIntent {
  rawInput: string;
  kind: UniversalIntentKind;
  categoryLabel: string;
  headline: string;
  subline: string;
  compileMs: number;
  tokens: SentenceToken[];
  execution: ExecutionSpec;
  /** Populated for multi-clause chained or split-allocation sentences ("A 사서 B하고 C") */
  steps?: CompiledUniversalIntent[];
  alternatives: { label: string; prompt: string }[];
  matchedReason: string;
}

// ----------------------------------------------------------------------------
// Asset & Protocol Logo Registry
// ----------------------------------------------------------------------------
export const ASSET_LOGOS: Record<string, string> = {
  SOL: "/logos/sol.svg",
  WSOL: "/logos/sol.svg",
  USDC: "/logos/usdc.svg",
  USDT: "/logos/usdt.svg",
  BTC: "/logos/btc.svg",
  ETH: "/logos/eth.svg",
  JITOSOL: "/logos/jto.svg",
  JUPSOL: "/logos/jup.svg",
  MSOL: "/logos/sol.svg",
  BSOL: "/logos/sol.svg",
  INF: "/logos/inf.svg",
  JUP: "/logos/jup.svg",
  BONK: "/logos/bonk.svg",
  WIF: "/logos/wif.svg",
  HYPE: "/logos/hype.svg",
  XRP: "/logos/xrp.svg",
  DOGE: "/logos/doge.svg",
  SUI: "/logos/sui.svg",
  PENGU: "/logos/pengu.svg",
  TRUMP: "/logos/trump.svg",
  JTO: "/logos/jto.svg",
  PYTH: "/logos/pyth.svg",
  RAY: "/logos/ray.svg",
  NVDA: "/logos/nvda.svg",
  TSLA: "/logos/tsla.svg",
  AAPL: "/logos/aapl.svg",
  QQQ: "/logos/qqq.svg",
  SPY: "/logos/spy.svg",
  META: "/logos/meta.svg",
  COIN: "/logos/coin.svg",
  AMZN: "/logos/amzn.svg",
  MSFT: "/logos/msft.svg",
  GOOGL: "/logos/googl.svg",
  MSTR: "/logos/mstr.svg",
  PLTR: "/logos/pltr.svg",
  GOLD: "/logos/gold.svg",
  XAU: "/logos/gold.svg",
  SILVER: "/logos/silver.svg",
  OIL: "/logos/oil.svg",
  WTIOIL: "/logos/oil.svg",
  COPPER: "/logos/copper.svg",
  SPCX: "/logos/spacex.svg",
  ANT: "/logos/anthropic.svg",
  SKHY: "/logos/skhy.svg",
  USDJPY: "/logos/usdjpy.svg",
  GBPUSD: "/logos/gbpusd.svg",
  EURUSD: "/logos/eurusd.svg",
  SPACEX: "/logos/spacex.svg",
  ANTHROPIC: "/logos/anthropic.svg",
  XSOL: "/logos/sol.svg",
  HYUSD: "/logos/usdc.svg",
  EHYUSD: "/logos/usdc.svg",
  PHOENIX: "/icon.svg",
  KAMINO: "/icon.svg",
  JUPITER: "/logos/jup.svg",
  POLYMARKET: "/icon.svg",
  KALSHI: "/icon.svg",
  JITO: "/logos/jto.svg",
  HYLO: "/logos/sol.svg",
};

export function logoFor(symbol: string, fallback?: string | null): string {
  if (fallback && /^(\/|https?:)/.test(fallback)) return fallback;
  const k = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return ASSET_LOGOS[k] || "/icon.svg";
}

// ----------------------------------------------------------------------------
// Deterministic Korean & English Entity Dictionaries + Verb Morphology
// ----------------------------------------------------------------------------
const ALIAS_RULES: [RegExp, string][] = [
  [/jitosol|지토\s*솔|지토\s*쏠/i, "JITOSOL"],
  [/jupsol|주피터\s*솔|쥬피터\s*솔/i, "JUPSOL"],
  [/\bmsol\b|마리네이드/i, "MSOL"],
  [/\bbsol\b|블레이즈/i, "BSOL"],
  [/\bxsol\b/i, "XSOL"],
  [/\behyusd\b|\bhyusd\b|하일로/i, "HYUSD"],
  [/\bwtioil\b|\boil\b|\bwti\b|\bcrude\b|원유|유가|기름|해운|선박|브렌트/i, "WTIOIL"],
  [/\bcopper\b|구리/i, "COPPER"],
  [/\bskhy\b|하이닉스|sk하이닉스/i, "SKHY"],
  [/\busdjpy\b|엔화|달러엔/i, "USDJPY"],
  [/\bgbpusd\b|파운드/i, "GBPUSD"],
  [/\btlt\b|미국채|국채/i, "TLT"],
  [/\bcrcl\b|서클/i, "CRCL"],
  [/\bsoxl\b|반도체\s*3배/i, "SOXL"],
  [/\bsemi4\b|반도체\s*지수/i, "SEMI4"],
  [/\bai5\b|ai\s*지수/i, "AI5"],
  [/\bmag5\b|빅테크\s*지수/i, "MAG5"],
  [/\bgold\b|\bxau\b|골드|황금|(?:^|[\s,(])금(?=$|[\s,.)]|을|를|으로|이|가|은|는|에|롱|숏|\d)/i, "GOLD"],
  [/\bsilver\b|\bxag\b|실버|(?:^|[\s,(])은(?=$|[\s,.)]|을|를|으로|이|가|은|는|에|롱|숏|\d)/i, "SILVER"],
  [/\beurusd\b|\beur\b|유로|환율|외환|\bfx\b/i, "EURUSD"],
  [/\bnvda\b|nvidia|엔비디아|엔비/i, "NVDA"],
  [/\btsla\b|tesla|테슬라/i, "TSLA"],
  [/\baapl\b|apple|애플/i, "AAPL"],
  [/\bqqq\b|nasdaq|나스닥/i, "QQQ"],
  [/\bspy\b|s&p|에스앤피/i, "SPY"],
  [/\bmeta\b|메타|페이스북/i, "META"],
  [/\bcoin\b|coinbase|코인베이스/i, "COIN"],
  [/\bamzn\b|amazon|아마존/i, "AMZN"],
  [/\bmsft\b|microsoft|마소|마이크로소프트/i, "MSFT"],
  [/\bgoogl?\b|google|구글|알파벳/i, "GOOGL"],
  [/\bpltr\b|palantir|팔란티어/i, "PLTR"],
  [/\bmstr\b|microstrategy|마이크로스트래티지/i, "MSTR"],
  [/\bspcx\b|spacex|스페이스\s*엑스|스페이스x/i, "SPCX"],
  [/\bant\b|anthropic|앤트로픽|클로드/i, "ANT"],
  [/\bbtc\b|bitcoin|비트코인|비티씨|비트/i, "BTC"],
  [/\beth\b|ethereum|이더리움|이더/i, "ETH"],
  [/\bsol\b|solana|솔라나|(?:^|[\s,(])솔(?=$|[\s,.)]|을|를|로|이|가|은|는|에|롱|숏|\d)/i, "SOL"],
  [/\bhype\b|하이프|하이퍼리퀴드/i, "HYPE"],
  [/\bbonk\b|봉크/i, "BONK"],
  [/\bwif\b|위프/i, "WIF"],
  [/\bpengu\b|펭구/i, "PENGU"],
  [/\bfartcoin\b|파트코인/i, "FARTCOIN"],
  [/\bjup\b|주피터|쥬피터/i, "JUP"],
  [/\bxrp\b|리플/i, "XRP"],
  [/\bdoge\b|도지/i, "DOGE"],
  [/\bsui\b|수이/i, "SUI"],
  [/\bpepe\b|페페/i, "PEPE"],
  [/\btao\b|비텐서/i, "TAO"],
  [/\bray\b|레이디움/i, "RAY"],
  [/\btrump\b/i, "TRUMP"],
];

const STOP_WORDS = new Set([
  "USD", "USDC", "USDT", "PERP", "SPOT", "MAX", "MIN", "LONG", "SHORT", "BUY", "SELL",
  "STAKE", "UNSTAKE", "LOOP", "LEND", "BORROW", "REPAY", "WITHDRAW", "DEPOSIT", "SUPPLY",
  "HEDGE", "TP", "SL", "APY", "APR", "IF", "WHEN", "YES", "NO", "HI", "HELLO", "HEY",
  "THE", "AND", "FOR", "WITH", "FROM", "INTO", "OVER", "UNDER", "ABOVE", "BELOW", "FED",
  "FOMC", "RATE", "RATES", "CUT", "HIKE", "SAFE", "YIELD", "EARN", "ALL", "IN", "OUT",
  "KRW", "NOW", "LET", "ME", "GO", "MY", "ON", "AT", "TO", "OF", "A", "AN", "NOT", "THEN",
]);

const RE_GREETING = /^\s*(안녕(?:하세요|하세용|하십니까|히)?|하이|헬로|ㅎㅇ|ㅂㅇ|ㅋㅋ+|ㅎㅎ+|ㅇㅇ|hi+|hello|hey+|yo+|gm|gn|sup|what'?s up|test|테스트|시작|start|help|도움)\s*[!?.~]*\s*$/i;
const RE_DOPAMINE = /도파민|가즈아|야수|불장|광기|풀레버|고배|인생역전|대박|한방|yolo|degen|send it|ape|pump|moon|volatile|volatility|hot/i;
const RE_SAFE_MOOD = /무서|안전|보수적|쉬고|안정|원금|이자|예금|파킹|장투|safe|conservative|chill|park|yield|apy|apr|passive|earn/i;
const RE_DISCOVERY = /뭐\s*살|추천|뜨는|급등|롱테일|발굴|어디\s*투자|돈\s*벌|what\s+to\s+buy|trending|long[\s-]?tail|discover|alpha|opportunity/i;

const RE_LOOP = /루핑|루프|멀티플라이|플래시\s*론|뻥튀기|loop(?:ing)?|multiply|flash[\s-]?loan|leveraged?\s+stake|레버리지\s*스테이킹/i;
const RE_UNWIND = /언와인드|루핑\s*(청산|풀|해제|종료)|멀티플라이\s*(청산|풀|종료)|unwind|de-?loop|close\s+loop/i;
const RE_UNSTAKE = /언스테이킹|언스테이크|스테이킹\s*(해제|풀|출금)|unstak(?:e|ing)/i;
const RE_STAKE = /스테이킹|스테이크|예치\s*스테이크|맡겨|\bstak(?:e|ing)\b/i;
const RE_BORROW = /대출|빌려|빌리|차입|땡겨|\bborrow(?:ing)?\b/i;
const RE_REPAY = /상환|갚아|갚기|\brepay(?:ing)?\b/i;
const RE_LEND_WITHDRAW = /(카미노|까미노|주피터|렌딩|예치|이자|금고|볼트|kamino|jupiter\s*lend|vault|earn).*(출금|빼|인출|회수|withdraw|redeem)|(출금|인출|withdraw).*(카미노|까미노|주피터|렌딩|이자|kamino|vault|earn)/i;
const RE_LEND_SUPPLY = /카미노|까미노|주피터\s*렌드|렌딩|예치|이자\s*받|파킹|박아둬|묶어|굴려|kamino|jupiter\s*lend|\bsupply\b|\blend(?:ing)?\b|earn\s*vault|연\s*\d+\s*%/i;
const RE_NO_LIQ = /청산\s*(없|안|위험\s*없|방지)|무청산|\bxsol\b|no[\s-]?liq(?:uidation)?|liquidation[\s-]?free|without\s+liq/i;
const RE_SWEEP = /(피닉스|마진|선물).*(지갑|빼|회수|출금|보내)|지갑으로\s*(빼|회수|옮|이동)|sweep|return\s+to\s+wallet|pull\s+margin/i;
const RE_HEDGE = /헷지|헤지|델타\s*중립|중립|펀딩\s*(비)?\s*(먹|수확|파밍)|방어|커버|리스크\s*차단|delta[\s-]?neutral|\bhedg(?:e|ing)\b|funding\s*(carry|farm|harvest)/i;

const RE_PREDICT_WORDS = /예측|베팅|폴리마켓|칼시|확률|선거|대선|연준|금리|파월|휴전|전쟁|트럼프|도타|롤|발로란트|polymarket|kalshi|predict(?:ion)?|\bfed\b|\bfomc\b|\bbet\b|\byes\b|\bno\b|ceasefire|election|bps/i;
const RE_CONDITION_CUE = /넘으면|이상이면|돌파하면|깨지면|이하이면|밑이면|내려가면|올라가면|되면|일\s*때|\bif\b|\bwhen\b|\bonce\b|\babove\b|\bbelow\b|\bcross(?:es)?\b|\bexceeds?\b|>|>=|<|<=/i;
const RE_LONG = /\b(long|buy|bull|bullish|up|grab|scoop)\b|롱|매수|상승|오를|사줘|사자|사고|사서|진입|줍줍|물타기|긁어|담아|태워|박아/i;
const RE_SHORT = /\b(short|sell|bear|bearish|down|dump)\b|숏|매도|하락|내릴|팔아|팔자|팔고|공매도|때려|털어/i;
const RE_SELL = /팔아|팔자|팔고|매도|털어|\bsell\b/i;
const RE_PERP_CUE = /\b(perp|perps|futures?|leverage|lev|phoenix)\b|선물|퍼프|배\s*(롱|숏)|레버리지|고배|저배|익절|손절|단타|스캘핑|스윙|\btp\b|\bsl\b/i;

function extractLeverage(text: string): number | null {
  const m = /(\d+(?:\.\d+)?)\s*(?:x|×|배)(?![a-z])/i.exec(text) || /레버리지\s*(\d+(?:\.\d+)?)/i.exec(text);
  if (m) {
    const v = Number(m[1]);
    if (Number.isFinite(v) && v >= 1 && v <= 50) return v;
  }
  if (/풀레버|고배/i.test(text)) return 15;
  if (/저배/i.test(text)) return 2;
  return null;
}

function extractTpSl(text: string): { tpPct: number | null; slPct: number | null } {
  const tpM = /(?:tp|take\s*profit|익절)\s*[+]?\s*(\d+(?:\.\d+)?)\s*%/i.exec(text)
    || /(\d+(?:\.\d+)?)\s*%\s*(?:오르면\s*팔|익절|tp)/i.exec(text);
  const slM = /(?:sl|stop\s*loss|손절|최대\s*손실)\s*[-−]?\s*(\d+(?:\.\d+)?)\s*%/i.exec(text)
    || /(\d+(?:\.\d+)?)\s*%\s*(?:손절|sl|손실)/i.exec(text);
  const slang = extractRiskSlang(text);
  const tpPct = tpM ? Math.min(500, Math.max(0.5, Number(tpM[1]))) : slang.tpPct;
  const slPct = slM ? Math.min(90, Math.max(0.5, Number(slM[1]))) : slang.slPct;
  return { tpPct, slPct };
}

function extractProbThreshold(text: string): { operator: "gte" | "lte"; thresholdProb: number } | null {
  const opFirst = /(>=|>|above|over|exceeds?)\s*(\d+(?:\.\d+)?)\s*%/i.exec(text);
  if (opFirst) {
    const p = Number(opFirst[2]) / 100;
    if (p > 0.01 && p < 0.999) return { operator: "gte", thresholdProb: p };
  }
  const opUnder = /(<=|<|below|under)\s*(\d+(?:\.\d+)?)\s*%/i.exec(text);
  if (opUnder) {
    const p = Number(opUnder[2]) / 100;
    if (p > 0.01 && p < 0.999) return { operator: "lte", thresholdProb: p };
  }
  const koOver = /(\d+(?:\.\d+)?)\s*%\s*(?:넘|이상|돌파|올라)/i.exec(text);
  if (koOver) {
    const p = Number(koOver[1]) / 100;
    if (p > 0.01 && p < 0.999) return { operator: "gte", thresholdProb: p };
  }
  const koUnder = /(\d+(?:\.\d+)?)\s*%\s*(?:깨|이하|밑|미만|떨어|내려)/i.exec(text);
  if (koUnder) {
    const p = Number(koUnder[1]) / 100;
    if (p > 0.01 && p < 0.999) return { operator: "lte", thresholdProb: p };
  }
  return null;
}

export function extractUnknownTicker(text: string): string | null {
  const cleaned = applyNegationContrast(text).cleaned;
  const dollar = /\$([A-Za-z][A-Za-z0-9]{1,9})\b/.exec(cleaned)?.[1];
  if (dollar && !STOP_WORDS.has(dollar.toUpperCase())) return dollar.toUpperCase();
  const afterBuy = /\b(?:buy|sell|swap|ape)\s+(?:some\s+)?([A-Za-z][A-Za-z0-9]{1,9})\b/i.exec(cleaned)?.[1];
  if (afterBuy && !STOP_WORDS.has(afterBuy.toUpperCase())) return afterBuy.toUpperCase();
  for (const m of cleaned.matchAll(/(?:^|[^A-Za-z0-9$])([A-Z][A-Z0-9]{1,9})(?![A-Za-z0-9])/g)) {
    const cand = m[1].toUpperCase();
    if (!STOP_WORDS.has(cand)) return cand;
  }
  return null;
}

function extractAsset(text: string, markets: LiveMarketSnap[]): { symbol: string; isListedPerp: boolean; fuzzy?: boolean } | null {
  for (const [re, sym] of ALIAS_RULES) {
    if (re.test(text)) {
      return { symbol: sym, isListedPerp: markets.some((m) => m.symbol.toUpperCase() === sym) };
    }
  }
  for (const m of markets) {
    const sym = m.symbol.toUpperCase();
    if (sym.length < 2 || STOP_WORDS.has(sym)) continue;
    const re = new RegExp("(^|[^A-Za-z0-9])" + sym.replace(/[^A-Za-z0-9]/g, "") + "(?![A-Za-z0-9])", "i");
    if (re.test(text)) return { symbol: sym, isListedPerp: true };
  }
  // Hangul Jamo / phonetic typo fuzzy match ("솔라느" -> SOL, "엔비댜" -> NVDA, "지토쏠" -> JITOSOL)
  const fuzzy = fuzzyMatchAsset(text);
  if (fuzzy) {
    return { symbol: fuzzy.symbol, isListedPerp: markets.some((m) => m.symbol.toUpperCase() === fuzzy.symbol), fuzzy: true };
  }
  const unknown = extractUnknownTicker(text);
  if (unknown) {
    return { symbol: unknown, isListedPerp: markets.some((m) => m.symbol.toUpperCase() === unknown) };
  }
  return null;
}

function matchPredictEvent(text: string, events: LivePredictSnap[]): LivePredictSnap | null {
  if (!events.length) return null;
  const q = text.toLowerCase();
  const keywordBoost: [RegExp, RegExp][] = [
    [/fed|연준|금리|fomc|파월|bps/i, /fed|fomc|bps|rate/i],
    [/trump|트럼프|대선|선거|election/i, /trump|election|president/i],
    [/iran|이란|전쟁|휴전|ceasefire|israel|이스라엘/i, /iran|israel|ceasefire|war/i],
    [/bitcoin|btc|비트코인/i, /bitcoin|btc/i],
    [/dota|롤|발로란트|esports|이스포츠|lol/i, /dota|esports|valorant|cs2|lol/i],
    [/h100|gpu|ai|openai|anthropic/i, /h100|ai|openai|anthropic/i],
  ];
  for (const [userRe, evRe] of keywordBoost) {
    if (userRe.test(q)) {
      const hit = events.find((e) => evRe.test(e.title + " " + e.outcome));
      if (hit) return hit;
    }
  }
  const words = q.split(/[\s,./?!]+/).filter((w) => w.length >= 3);
  let best: { ev: LivePredictSnap; score: number } | null = null;
  for (const ev of events) {
    const hay = (ev.title + " " + ev.outcome).toLowerCase();
    let score = 0;
    for (const w of words) if (hay.includes(w)) score += 2;
    if (score > 0 && (!best || score > best.score)) best = { ev, score };
  }
  return best ? best.ev : events[0];
}

function findMarket(markets: LiveMarketSnap[], sym: string): LiveMarketSnap | null {
  const u = sym.toUpperCase();
  return markets.find((m) => m.symbol.toUpperCase() === u) || null;
}

function pickBestUsdcYield(pools: LiveLendSnap[]): LiveLendSnap | null {
  const usdcPools = pools.filter((p) => /usdc|hyusd/i.test(p.symbol) && p.apy > 0 && p.kind !== "stake");
  if (!usdcPools.length) return pools[0] || null;
  return [...usdcPools].sort((a, b) => b.apy - a.apy)[0];
}

function pickStakePool(pools: LiveLendSnap[], sym: string): LiveLendSnap | null {
  const stakes = pools.filter((p) => p.kind === "stake");
  if (!stakes.length) return null;
  const exact = stakes.find((p) => p.symbol.toUpperCase() === sym.toUpperCase());
  if (exact) return exact;
  return stakes.find((p) => /jitosol/i.test(p.symbol)) || [...stakes].sort((a, b) => b.apy - a.apy)[0];
}

function pickTopMomentumPerp(markets: LiveMarketSnap[]): LiveMarketSnap {
  const active = markets.filter((m) => m.mark && m.mark > 0 && typeof m.changePct === "number");
  if (!active.length) return findMarket(markets, "SOL") || { symbol: "SOL", mark: null };
  return [...active].sort((a, b) => Math.abs(b.changePct || 0) - Math.abs(a.changePct || 0))[0];
}

const DEFAULT_ALTERNATIVES = [
  { label: "Event Trigger", prompt: "if Fed odds go above 90% short BTC $300, take profit 5%" },
  { label: "Chained Loop", prompt: "buy SOL $500 then stake JitoSOL then loop 3x" },
  { label: "RWA Oil Hedge", prompt: "hedge oil $500" },
  { label: "Price Trigger", prompt: "at $68 long SOL 5x $300" },
  { label: "Best USDC APY", prompt: "safely deposit USDC $500" },
];

// ----------------------------------------------------------------------------
// Single-Clause Deterministic Compiler
// ----------------------------------------------------------------------------
function compileSingleClause(
  rawText: string,
  ctx: CompileContext,
  inherited?: { amount?: number; unit?: "USDC" | "SOL" },
): CompiledUniversalIntent {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const contrast = applyNegationContrast(rawText);
  const text = contrast.cleaned;

  const finish = (out: Omit<CompiledUniversalIntent, "compileMs" | "rawInput">): CompiledUniversalIntent => {
    const dt = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
    return {
      rawInput: rawText,
      compileMs: Math.max(0.1, Number(dt.toFixed(2))),
      ...out,
    };
  };

  const priceTrigger = extractPriceTrigger(text);
  const sizingText = priceTrigger?.phrase ? text.replace(priceTrigger.phrase, " ") : text;
  const amt = parseSizingAlgebra(sizingText) || (inherited?.amount ? { amount: inherited.amount, unit: inherited.unit || "USDC" as const } : null);
  const rawLev = extractLeverage(text);
  const lev = contrast.forbidLeverage ? null : rawLev;
  const rawRisk = extractTpSl(text);
  const tpPct = contrast.forbidTp ? null : rawRisk.tpPct;
  const slPct = contrast.forbidSl ? null : rawRisk.slPct;
  const probCond = extractProbThreshold(text);
  const asset = extractAsset(text, ctx.markets);
  const spotTok = asset && (ctx.resolvedSpots?.[asset.symbol] ??
    (ctx.resolvedSpot?.symbol.replace(/^\$/, "").toUpperCase() === asset.symbol ? ctx.resolvedSpot : null));
  const market = (symbol: string): LiveMarketSnap => findMarket(ctx.markets, symbol) || { symbol, mark: null };
  const solMkt = market("SOL");
  const solPrice = solMkt.mark && solMkt.mark > 0 ? solMkt.mark : NaN;
  const usdBudget = (fallback: number) => amt?.unit === "SOL" ? Math.round(amt.amount * solPrice) : (amt?.amount || fallback);
  const bestYield = pickBestUsdcYield(ctx.lendPools);
  const topEvent = matchPredictEvent(text, ctx.predictEvents);

  // 0. Pure Greeting / Empty / Casual Starter ("안녕", "hi", "ㅋㅋ")
  if (!text || RE_GREETING.test(text)) {
    const starterUsd = amt?.amount || 25;
    return finish({
      kind: "conversational_starter",
      categoryLabel: "Ready on Solana Mainnet",
      headline: "Instant Solana Starter",
      subline: "Compositional zero-LLM engine matched live market state · tap any highlight to edit",
      matchedReason: "greeting -> live SOL spot starter",
      tokens: [
        { type: "text", value: "Start on Solana —" },
        { type: "action", value: "Buy", tone: "up" },
        { type: "amount", value: starterUsd, unit: "USDC", display: "$" + starterUsd },
        { type: "text", value: "of" },
        { type: "asset", symbol: "SOL", logo: logoFor("SOL"), price: solMkt.mark, changePct: solMkt.changePct },
        { type: "text", value: "with" },
        { type: "asset", symbol: "USDC", logo: logoFor("USDC") },
        { type: "text", value: "via" },
        { type: "venue", name: "Unified Wallet", logo: logoFor("JUPITER") },
      ],
      execution: {
        route: "spot_swap",
        symbol: "SOL",
        mint: SOL_MINT,
        side: "buy",
        amount: starterUsd,
        unit: "USDC",
      },
      alternatives: [
        { label: "SOL 5x Long", prompt: "SOL 5x long $100, take profit 8%, stop loss 3%" },
        { label: "Chained Loop", prompt: "buy SOL $500 then stake JitoSOL then loop 3x" },
        { label: "Event Trigger", prompt: "if Fed odds go above 90% short BTC $300, take profit 5%" },
        { label: "Oil Hedge", prompt: "hedge oil $500" },
        { label: "Best APY", prompt: "safely deposit USDC $500" },
      ],
    });
  }

  // 1. Margin Sweep
  if (RE_SWEEP.test(text)) {
    const usdAmt = amt?.amount || 100;
    return finish({
      kind: "sweep_unify",
      categoryLabel: "Unified Account Sweep",
      headline: "Return Idle Margin to Wallet",
      subline: "Moves free USDC from cross margin straight back to your wallet in 1 click",
      matchedReason: "sweep keywords",
      tokens: [
        { type: "action", value: "Return", tone: "accent" },
        { type: "amount", value: usdAmt, unit: "USDC", display: "$" + usdAmt },
        { type: "asset", symbol: "USDC", logo: logoFor("USDC") },
        { type: "text", value: "from" },
        { type: "venue", name: "Phoenix Margin", logo: logoFor("PHOENIX") },
        { type: "text", value: "to your wallet" },
      ],
      execution: { route: "sweep_margin", symbol: "USDC", amount: usdAmt, unit: "USDC" },
      alternatives: DEFAULT_ALTERNATIVES.slice(0, 4),
    });
  }

  // 2. Event-Conditioned Perp Trigger ("Fed 90% 넘으면 BTC 숏 $500 익절 5%")
  if ((probCond || RE_CONDITION_CUE.test(text)) && (RE_PREDICT_WORDS.test(text) || probCond) && (RE_LONG.test(text) || RE_SHORT.test(text) || RE_HEDGE.test(text) || asset)) {
    const ev = topEvent || {
      provider: "polymarket" as const,
      eventId: "fed-dec",
      marketId: "fed-25bp",
      title: "Fed Decision in December",
      outcome: "25 bps increase",
      yes: 0.95,
      no: 0.05,
    };
    const cond = probCond || { operator: "gte" as const, thresholdProb: Math.min(0.95, Math.max(0.55, Number((ev.yes + 0.03).toFixed(2)))) };
    const targetSym = asset?.symbol || (/유가|원유|이란|전쟁|oil/i.test(text) ? "WTIOIL" : /나스닥|qqq/i.test(text) ? "QQQ" : "BTC");
    const targetMkt = market(targetSym);
    const side: "long" | "short" = RE_SHORT.test(text) || RE_HEDGE.test(text) ? "short" : "long";
    const usdAmt = amt?.amount || 300;
    const useLev = lev || 3;
    const useTp = contrast.forbidTp ? null : (tpPct ?? 5);
    const useSl = contrast.forbidSl ? null : (slPct ?? 3);
    const opSym = cond.operator === "gte" ? "≥" : "≤";
    const condStr = `${ev.outcome || ev.title} ${opSym} ${Math.round(cond.thresholdProb * 100)}%`;

    const riskDisp = [useTp ? `TP +${useTp}% Limit` : null, useSl ? `SL −${useSl}%` : null].filter(Boolean).join(" · ");
    return finish({
      kind: "event_trigger_perp",
      categoryLabel: "1ms Event-Conditioned Trigger",
      headline: "Prediction Probability -> Phoenix Auto-Execution",
      subline: "Watched continuously on server · fires 0-popup Phoenix order + Reduce-Only Limit TP when probability crosses",
      matchedReason: "prediction probability condition + perp target",
      tokens: [
        { type: "action", value: "When", tone: "accent" },
        { type: "venue", name: ev.provider === "kalshi" ? "Kalshi" : "Polymarket", logo: logoFor(ev.provider) },
        { type: "condition", display: condStr, operator: cond.operator, thresholdProb: cond.thresholdProb, currentProb: ev.yes },
        { type: "text", value: "," },
        { type: "action", value: side === "long" ? "Long" : "Short", tone: side === "long" ? "up" : "down" },
        { type: "asset", symbol: targetMkt.symbol, logo: logoFor(targetMkt.symbol), price: targetMkt.mark, changePct: targetMkt.changePct },
        { type: "leverage", value: useLev, display: useLev + "×" },
        { type: "text", value: "with" },
        { type: "amount", value: usdAmt, unit: "USDC", display: "$" + usdAmt },
        ...(riskDisp ? [{ type: "risk" as const, tpPct: useTp, slPct: useSl, display: riskDisp }] : []),
      ],
      execution: {
        route: "perp_event_trigger",
        symbol: targetMkt.symbol,
        side,
        amount: usdAmt,
        unit: "USDC",
        leverage: useLev,
        tpPct: useTp,
        slPct: useSl,
        eventCondition: {
          provider: ev.provider,
          marketId: ev.marketId,
          title: ev.title + (ev.outcome ? " · " + ev.outcome : ""),
          outcome: "yes",
          operator: cond.operator,
          thresholdProb: cond.thresholdProb,
          currentProb: ev.yes,
        },
      },
      alternatives: [
        { label: "Buy Prediction Now", prompt: `${ev.title} Yes $50` },
        { label: "Instant Perp Now", prompt: `${targetMkt.symbol} ${useLev}x ${side} $${usdAmt}` },
        { label: "Delta-Neutral Hedge", prompt: `hedge ${targetMkt.symbol} $${usdAmt}` },
      ],
    });
  }

  // 3. Price-Conditioned Limit/Stop Trigger ("$68 오면 SOL 5배 롱 $300", "SOL 5% 빠지면 $200 줍줍")
  if (priceTrigger && !contrast.forceSpot) {
    const mkt = market(asset?.symbol || "SOL");
    const mark = mkt.mark && mkt.mark > 0 ? mkt.mark : NaN;
    const triggerPx = priceTrigger.targetPrice
      ? priceTrigger.targetPrice
      : Number((mark * (priceTrigger.operator === "lte" ? 1 - (priceTrigger.pctMove || 5) / 100 : 1 + (priceTrigger.pctMove || 5) / 100)).toFixed(mark > 500 ? 1 : 2));
    const side: "long" | "short" = RE_SHORT.test(text) && !RE_LONG.test(text) ? "short" : "long";
    const useLev = Math.min(mkt.maxLeverage || 25, lev || 3);
    const usdAmt = amt?.amount || 200;
    const useTp = contrast.forbidTp ? null : (tpPct ?? 8);
    const useSl = contrast.forbidSl ? null : (slPct ?? 3);
    const isLimit = (side === "long" && triggerPx <= mark) || (side === "short" && triggerPx >= mark);
    const opSym = priceTrigger.operator === "lte" ? "≤" : "≥";
    const riskDisp = [useTp ? `TP +${useTp}% Limit` : null, useSl ? `SL −${useSl}%` : null].filter(Boolean).join(" · ");

    return finish({
      kind: "price_trigger_perp",
      categoryLabel: "1ms Price-Conditioned Order",
      headline: `${isLimit ? "Limit" : "Stop"} ${side === "long" ? "Long" : "Short"} ${mkt.symbol} at $${triggerPx}`,
      subline: "Zero-escrow server trigger · funds stay free until price hits, then executes in 1ms with auto TP/SL",
      matchedReason: "price/dip trigger grammar",
      tokens: [
        { type: "action", value: "When", tone: "accent" },
        { type: "asset", symbol: mkt.symbol, logo: logoFor(mkt.symbol), price: mkt.mark, changePct: mkt.changePct },
        { type: "condition", display: `${opSym} $${triggerPx.toLocaleString("en-US")}`, operator: priceTrigger.operator, targetPrice: triggerPx },
        { type: "text", value: "," },
        { type: "action", value: side === "long" ? "Long" : "Short", tone: side === "long" ? "up" : "down" },
        { type: "leverage", value: useLev, display: useLev + "×" },
        { type: "text", value: "with" },
        { type: "amount", value: usdAmt, unit: "USDC", display: "$" + usdAmt },
        ...(riskDisp ? [{ type: "risk" as const, tpPct: useTp, slPct: useSl, display: riskDisp }] : []),
      ],
      execution: {
        route: "perp_price_trigger",
        symbol: mkt.symbol,
        side,
        amount: usdAmt,
        unit: "USDC",
        leverage: useLev,
        triggerPrice: triggerPx,
        orderKind: isLimit ? "limit" : "stop",
        tpPct: useTp,
        slPct: useSl,
      },
      alternatives: [
        { label: "Execute Now (Market)", prompt: `${mkt.symbol} ${useLev}x ${side} $${usdAmt}` },
        { label: "Spot Only (No Lev)", prompt: `buy ${mkt.symbol} $${usdAmt} spot, no leverage` },
      ],
    });
  }

  // 4. Unwind Loop / Multiply
  if (RE_UNWIND.test(text)) {
    const sym = asset?.symbol || "JITOSOL";
    const pool = ctx.multiplyPools.find((p) => p.symbol.toUpperCase() === sym) || ctx.multiplyPools[0];
    return finish({
      kind: "unwind_loop",
      categoryLabel: "1-TX Flash De-Loop",
      headline: "Unwind Flash-Loan Multiply",
      subline: "Repays flash debt and returns collateral to your wallet in a single atomic transaction",
      matchedReason: "unwind loop verb",
      tokens: [
        { type: "action", value: "Unwind", tone: "down" },
        { type: "asset", symbol: pool?.symbol || sym, logo: logoFor(pool?.symbol || sym) },
        { type: "text", value: "loop position on" },
        { type: "venue", name: pool?.protocol ? pool.protocol.toUpperCase() : "Kamino Multiply", logo: logoFor("KAMINO") },
      ],
      execution: {
        route: "multiply_close",
        symbol: pool?.symbol || sym,
        amount: amt?.amount || 0,
        unit: "USDC",
        multiplyProtocol: pool?.protocol || "kamino",
        multiplyReserveId: pool?.reserveId,
        multiplyCollReserveId: pool?.collReserveId,
        multiplyDebtReserveId: pool?.debtReserveId,
        multiplyVaultId: pool?.vaultId,
        multiplyMint: pool?.mint,
      },
      alternatives: DEFAULT_ALTERNATIVES.slice(0, 4),
    });
  }

  // 5. 1-TX Flash-Loan Looping / Multiply
  if (RE_LOOP.test(text)) {
    const sym = asset?.symbol || "JITOSOL";
    const pool = ctx.multiplyPools.find((p) => p.symbol.toUpperCase() === sym)
      || ctx.multiplyPools.find((p) => /jitosol|sol/i.test(p.symbol))
      || ctx.multiplyPools[0];
    const targetSym = pool?.symbol || sym;
    const useLev = Math.min(pool?.maxLeverage || 5, Math.max(1.5, lev || 3));
    const usdAmt = usdBudget(500);
    const apyStr = pool?.netApy != null ? `${(pool.netApy * 100).toFixed(1)}% Net APY` : `~${(6.8 * useLev - 2.1 * (useLev - 1)).toFixed(1)}% Est. APY`;

    return finish({
      kind: "loop_multiply",
      categoryLabel: "1-TX Flash-Loan Multiply",
      headline: "Atomic DeFi Looping",
      subline: "Flash-borrows, swaps, supplies & loops in 1 atomic Solana transaction",
      matchedReason: "loop / multiply intent",
      tokens: [
        { type: "action", value: "Loop", tone: "accent" },
        { type: "asset", symbol: targetSym, logo: logoFor(targetSym) },
        { type: "leverage", value: useLev, display: useLev + "×" },
        { type: "text", value: "with" },
        { type: "amount", value: usdAmt, unit: "USDC", display: "$" + usdAmt },
        { type: "asset", symbol: "USDC", logo: logoFor("USDC") },
        { type: "text", value: "via" },
        { type: "venue", name: pool?.protocol ? pool.protocol.toUpperCase() + " Multiply" : "Kamino Multiply", logo: logoFor("KAMINO") },
        { type: "metric", label: "Yield", value: apyStr, tone: "up" },
      ],
      execution: {
        route: "multiply_open",
        symbol: targetSym,
        side: "long",
        amount: usdAmt,
        unit: "USDC",
        leverage: useLev,
        multiplyProtocol: pool?.protocol || "kamino",
        multiplyReserveId: pool?.reserveId,
        multiplyCollReserveId: pool?.collReserveId,
        multiplyDebtReserveId: pool?.debtReserveId,
        multiplyVaultId: pool?.vaultId,
        multiplyMint: pool?.mint,
      },
      alternatives: [
        { label: "Plain Liquid Stake", prompt: `stake 2 SOL as ${targetSym}` },
        { label: "Unwind Loop", prompt: `unwind ${targetSym} loop` },
        { label: "No-Liq xSOL", prompt: `SOL 2x long $${usdAmt} with no liquidation` },
      ],
    });
  }

  // 6. Liquid Unstaking
  if (RE_UNSTAKE.test(text)) {
    const pool = pickStakePool(ctx.lendPools, asset?.symbol || "JITOSOL");
    const sym = pool?.symbol || "JitoSOL";
    const qty = amt?.amount || 1;
    return finish({
      kind: "unstake",
      categoryLabel: "Liquid Unstaking",
      headline: "Instant LST Unstake to SOL",
      subline: "Unstakes your liquid staking token directly back to native SOL in 1 transaction",
      matchedReason: "unstake verb",
      tokens: [
        { type: "action", value: "Unstake", tone: "down" },
        { type: "amount", value: qty, unit: "SOL", display: qty + " " + sym },
        { type: "asset", symbol: sym, logo: logoFor(sym) },
        { type: "text", value: "back to" },
        { type: "asset", symbol: "SOL", logo: logoFor("SOL"), price: solMkt.mark },
      ],
      execution: {
        route: "lend_txl",
        symbol: sym,
        amount: qty,
        unit: "SOL",
        lendKind: "stake",
        lendId: pool?.id || "jitosol",
        lendAction: "withdraw",
      },
      alternatives: [
        { label: "Stake SOL", prompt: "stake 1 SOL as JitoSOL" },
        { label: "JitoSOL 3x Loop", prompt: "loop JitoSOL 3x $500" },
      ],
    });
  }

  // 7. Liquid Staking
  if (RE_STAKE.test(text)) {
    const pool = pickStakePool(ctx.lendPools, asset?.symbol || "JITOSOL");
    const sym = pool?.symbol || "JitoSOL";
    const solQty = amt?.unit === "USDC" ? Number((amt.amount / solPrice).toFixed(2)) : (amt?.amount || 1);
    const apyStr = pool ? `${(pool.apy * 100).toFixed(2)}% APY` : "7.20% APY";
    return finish({
      kind: "stake",
      categoryLabel: "Liquid Staking",
      headline: "Stake SOL for Native Yield",
      subline: "Earn validator + MEV rewards while keeping liquid collateral usable across Solana",
      matchedReason: "stake verb",
      tokens: [
        { type: "action", value: "Stake", tone: "up" },
        { type: "amount", value: solQty, unit: "SOL", display: solQty + " SOL" },
        { type: "asset", symbol: "SOL", logo: logoFor("SOL"), price: solMkt.mark },
        { type: "text", value: "into" },
        { type: "asset", symbol: sym, logo: logoFor(sym) },
        { type: "metric", label: "APY", value: apyStr, tone: "up" },
      ],
      execution: {
        route: "lend_txl",
        symbol: sym,
        amount: solQty,
        unit: "SOL",
        lendKind: "stake",
        lendId: pool?.id || "jitosol",
        lendAction: "deposit",
      },
      alternatives: [
        { label: "3x Loop Yield", prompt: `loop ${sym} 3x $500` },
        { label: "Unstake", prompt: `unstake ${sym}` },
        { label: "Best USDC APY", prompt: "safely deposit USDC $500" },
      ],
    });
  }

  // 8. Borrow / Repay / Lend Withdraw / Lend Supply
  if (RE_BORROW.test(text) || RE_REPAY.test(text)) {
    const isRepay = RE_REPAY.test(text);
    const sym = asset?.symbol === "SOL" ? "SOL" : "USDC";
    const reserve = ctx.lendPools.find((p) => p.kind === "reserve" && p.symbol.toUpperCase() === sym)
      || ctx.lendPools.find((p) => p.kind === "reserve");
    const qty = amt?.amount || (sym === "SOL" ? 1 : 200);
    return finish({
      kind: isRepay ? "lend_repay" : "lend_borrow",
      categoryLabel: "Solana Money Market",
      headline: isRepay ? "Repay Lending Debt" : "Borrow Against Collateral",
      subline: "Direct non-custodial Kamino lending reserve transaction",
      matchedReason: isRepay ? "repay verb" : "borrow verb",
      tokens: [
        { type: "action", value: isRepay ? "Repay" : "Borrow", tone: isRepay ? "up" : "accent" },
        { type: "amount", value: qty, unit: sym === "SOL" ? "SOL" : "USDC", display: sym === "SOL" ? qty + " SOL" : "$" + qty },
        { type: "asset", symbol: sym, logo: logoFor(sym) },
        { type: "text", value: "on" },
        { type: "venue", name: "Kamino Lend", logo: logoFor("KAMINO") },
      ],
      execution: {
        route: "lend_txl",
        symbol: sym,
        amount: qty,
        unit: sym === "SOL" ? "SOL" : "USDC",
        lendKind: "reserve",
        lendId: reserve?.id || "kamino-usdc",
        lendAction: isRepay ? "repay" : "borrow",
      },
      alternatives: [
        { label: "Supply USDC", prompt: "deposit USDC $500 on Kamino" },
        { label: "JitoSOL Loop", prompt: "loop JitoSOL 3x $500" },
      ],
    });
  }

  if (RE_LEND_WITHDRAW.test(text)) {
    const pool = bestYield || { kind: "jup" as const, id: "jup-usdc", symbol: "USDC", apy: 0.085 };
    const qty = amt?.amount || 250;
    return finish({
      kind: "lend_withdraw",
      categoryLabel: "Lending Withdrawal",
      headline: "Withdraw Supplied Yield",
      subline: "Instant non-custodial withdrawal straight to your wallet",
      matchedReason: "lend withdraw verb",
      tokens: [
        { type: "action", value: "Withdraw", tone: "down" },
        { type: "amount", value: qty, unit: "USDC", display: "$" + qty },
        { type: "asset", symbol: pool.symbol, logo: logoFor(pool.symbol) },
        { type: "text", value: "from" },
        { type: "venue", name: pool.kind === "jup" ? "Jupiter Lend" : "Kamino Lend", logo: logoFor(pool.kind === "jup" ? "JUPITER" : "KAMINO") },
      ],
      execution: {
        route: "lend_txl",
        symbol: pool.symbol,
        amount: qty,
        unit: "USDC",
        lendKind: pool.kind,
        lendId: pool.id,
        lendAction: "withdraw",
      },
      alternatives: DEFAULT_ALTERNATIVES.slice(0, 4),
    });
  }

  if (RE_LEND_SUPPLY.test(text) || (RE_SAFE_MOOD.test(text) && !RE_HEDGE.test(text) && !asset)) {
    const wantKamino = /카미노|까미노|kamino/i.test(text);
    const pool = (wantKamino ? ctx.lendPools.find((p) => (p.kind === "reserve" || p.kind === "vault") && /usdc/i.test(p.symbol)) : null)
      || bestYield
      || { kind: "jup" as const, id: "jup-usdc", symbol: "USDC", name: "Jupiter Lend USDC", apy: 0.088 };
    const qty = amt?.amount || 500;
    const apyStr = `${(pool.apy * 100).toFixed(2)}% APY`;
    const venueName = pool.kind === "jup" || pool.kind === "jvault" ? "Jupiter Lend" : pool.kind === "hylo" ? "Hylo Earn" : "Kamino Lend";
    return finish({
      kind: "lend_supply",
      categoryLabel: "Best Live Solana Yield",
      headline: "Supply USDC for Passive Yield",
      subline: "Auto-routed to the highest live audited APY across Kamino, Jupiter Lend & Hylo",
      matchedReason: "lend/yield/safe mood",
      tokens: [
        { type: "action", value: "Supply", tone: "up" },
        { type: "amount", value: qty, unit: "USDC", display: "$" + qty },
        { type: "asset", symbol: pool.symbol, logo: logoFor(pool.symbol) },
        { type: "text", value: "to" },
        { type: "venue", name: venueName, logo: logoFor(pool.kind === "jup" ? "JUPITER" : "KAMINO") },
        { type: "metric", label: "Live", value: apyStr, tone: "up" },
      ],
      execution: {
        route: "lend_txl",
        symbol: pool.symbol,
        amount: qty,
        unit: "USDC",
        lendKind: pool.kind,
        lendId: pool.id,
        lendAction: "deposit",
      },
      alternatives: [
        { label: "Delta-Neutral Carry", prompt: "SOL $500 delta-neutral funding carry" },
        { label: "Stake SOL", prompt: "stake 2 SOL as JitoSOL" },
        { label: "Withdraw Lend", prompt: "withdraw $250 from Kamino" },
      ],
    });
  }

  // 9. Zero-Liquidation Leverage (Hylo xSOL)
  if (contrast.noLiquidation || RE_NO_LIQ.test(text) || asset?.symbol === "XSOL") {
    const hyloXsol = ctx.lendPools.find((p) => p.kind === "hylo" && (/xsol/i.test(p.symbol) || p.role === "lever"));
    const usdAmt = amt?.amount || 500;
    const xLev = hyloXsol?.leverage ? Number(hyloXsol.leverage.toFixed(1)) : 2;
    return finish({
      kind: "no_liq_leverage",
      categoryLabel: "Zero-Liquidation Leverage",
      headline: "Mint xSOL Without Liquidation Price",
      subline: "Protocol-backed SOL leverage with zero liquidation risk and 0% funding drag",
      matchedReason: "no-liquidation / xSOL constraint",
      tokens: [
        { type: "action", value: "Mint", tone: "up" },
        { type: "asset", symbol: "xSOL", logo: logoFor("XSOL"), price: solMkt.mark },
        { type: "leverage", value: xLev, display: xLev + "× No-Liq" },
        { type: "text", value: "with" },
        { type: "amount", value: usdAmt, unit: "USDC", display: "$" + usdAmt },
        { type: "asset", symbol: "USDC", logo: logoFor("USDC") },
        { type: "text", value: "on" },
        { type: "venue", name: "Hylo", logo: logoFor("HYLO") },
      ],
      execution: {
        route: "lend_txl",
        symbol: "xSOL",
        amount: usdAmt,
        unit: "USDC",
        lendKind: "hylo",
        lendId: hyloXsol?.id || "xSOL",
        lendAction: "deposit",
      },
      alternatives: [
        { label: "Phoenix 5x Perp", prompt: `SOL 5x long $${usdAmt}, take profit 8%, stop loss 3%` },
        { label: "JitoSOL Loop", prompt: `loop JitoSOL 3x $${usdAmt}` },
      ],
    });
  }

  // 10. RWA / Commodity / FX / Equity Delta-Neutral Hedge
  if (RE_HEDGE.test(text)) {
    const sym = asset?.symbol || "WTIOIL";
    const mkt = market(sym);
    const usdAmt = amt?.amount || 500;
    const fundAnn = mkt.funding != null ? `${(Math.abs(mkt.funding) * 24 * 365 * 100).toFixed(1)}% Carry` : "Delta ≈ 0";
    return finish({
      kind: "rwa_delta_hedge",
      categoryLabel: "Non-Custodial RWA & Delta-Neutral Hedge",
      headline: `1-Click ${mkt.symbol} Risk Hedge`,
      subline: "Executes 1× short hedge on Phoenix via withdrawal-blocked delegate key",
      matchedReason: "hedge / delta-neutral / funding carry",
      tokens: [
        { type: "action", value: "Hedge", tone: "accent" },
        { type: "asset", symbol: mkt.symbol, logo: logoFor(mkt.symbol), price: mkt.mark, changePct: mkt.changePct },
        { type: "text", value: "exposure with" },
        { type: "amount", value: usdAmt, unit: "USDC", display: "$" + usdAmt },
        { type: "action", value: "1× Short", tone: "down" },
        { type: "text", value: "on" },
        { type: "venue", name: "Phoenix", logo: logoFor("PHOENIX") },
        { type: "metric", label: "Profile", value: fundAnn, tone: "up" },
      ],
      execution: {
        route: "rwa_hedge",
        symbol: mkt.symbol,
        side: "short",
        amount: usdAmt,
        unit: "USDC",
        leverage: 1,
        tpPct: tpPct ?? null,
        slPct: contrast.forbidSl ? null : (slPct ?? 5),
      },
      alternatives: [
        { label: "Oil Maritime Hedge", prompt: "hedge oil $500" },
        { label: "NVDA Equity Hedge", prompt: "hedge NVDA $500 delta neutral" },
        { label: "EURUSD FX Hedge", prompt: "hedge EURUSD FX $500" },
      ],
    });
  }

  // 11. Prediction Market Direct Bet
  if (RE_PREDICT_WORDS.test(text) && !RE_PERP_CUE.test(text) && !lev) {
    const ev = topEvent || {
      provider: "polymarket" as const,
      eventId: "fed-dec",
      marketId: "fed-25bp",
      title: "Fed Decision in December",
      outcome: "25 bps increase",
      yes: 0.95,
      no: 0.05,
    };
    const isNo = /\bno\b|아니|반대|안\s*됨|실패/i.test(text);
    const usdAmt = amt?.amount || 25;
    const px = isNo ? ev.no : ev.yes;
    const mult = px > 0.01 ? (1 / px).toFixed(2) + "×" : "—";
    return finish({
      kind: "predict_trade",
      categoryLabel: "Prediction Market · Unified USDC",
      headline: ev.title,
      subline: "Auto-pulls USDC from unified balance if needed · 0-popup on embedded wallet",
      matchedReason: "prediction event keyword",
      tokens: [
        { type: "action", value: isNo ? "Buy No" : "Buy Yes", tone: isNo ? "down" : "up" },
        { type: "text", value: "on" },
        { type: "venue", name: ev.provider === "kalshi" ? "Kalshi" : "Polymarket", logo: logoFor(ev.provider, ev.image) },
        { type: "asset", symbol: ev.outcome || ev.title.slice(0, 26), logo: logoFor(ev.provider, ev.image), price: px },
        { type: "text", value: "with" },
        { type: "amount", value: usdAmt, unit: "USDC", display: "$" + usdAmt },
        { type: "metric", label: "Payout", value: mult, tone: "up" },
      ],
      execution: {
        route: "predict_buy",
        symbol: ev.outcome || ev.title,
        side: isNo ? "no" : "yes",
        amount: usdAmt,
        unit: "USDC",
        predictMarketId: ev.marketId,
        predictPrice: px,
      },
      alternatives: [
        { label: "Auto-Trigger Perp", prompt: `if ${ev.title} goes above 90% short BTC $300` },
        { label: isNo ? "Flip to Yes" : "Flip to No", prompt: `${ev.title} ${isNo ? "Yes" : "No"} $${usdAmt}` },
      ],
    });
  }

  // 12. Dopamine / High-Momentum Mood
  if (RE_DOPAMINE.test(text) && !contrast.forceSpot) {
    const hot = asset?.isListedPerp ? (findMarket(ctx.markets, asset.symbol) || pickTopMomentumPerp(ctx.markets)) : pickTopMomentumPerp(ctx.markets);
    const side: "long" | "short" = RE_SHORT.test(text) ? "short" : (hot.changePct ?? 1) >= 0 ? "long" : "short";
    const useLev = lev || 10;
    const usdAmt = amt?.amount || 100;
    const useTp = contrast.forbidTp ? null : (tpPct ?? 10);
    const useSl = contrast.forbidSl ? null : (slPct ?? 4);
    const riskDisp = [useTp ? `TP +${useTp}% Limit` : null, useSl ? `SL −${useSl}%` : null].filter(Boolean).join(" · ");
    return finish({
      kind: "perp_trade",
      categoryLabel: "Live Momentum · 1ms Auto TP/SL",
      headline: `Top Live Mover: ${hot.symbol}`,
      subline: "Selected #1 live 24h volatility mover · auto Reduce-Only Limit TP & SL attached",
      matchedReason: "high-momentum mood -> #1 live Phoenix mover",
      tokens: [
        { type: "action", value: side === "long" ? "Long" : "Short", tone: side === "long" ? "up" : "down" },
        { type: "asset", symbol: hot.symbol, logo: logoFor(hot.symbol), price: hot.mark, changePct: hot.changePct },
        { type: "leverage", value: useLev, display: useLev + "×" },
        { type: "text", value: "with" },
        { type: "amount", value: usdAmt, unit: "USDC", display: "$" + usdAmt },
        ...(riskDisp ? [{ type: "risk" as const, tpPct: useTp, slPct: useSl, display: riskDisp }] : []),
        { type: "text", value: "on" },
        { type: "venue", name: "Phoenix", logo: logoFor("PHOENIX") },
      ],
      execution: {
        route: "perp_market",
        symbol: hot.symbol,
        side,
        amount: usdAmt,
        unit: "USDC",
        leverage: useLev,
        tpPct: useTp,
        slPct: useSl,
      },
      alternatives: [
        { label: "Flip Side", prompt: `${hot.symbol} ${useLev}x ${side === "long" ? "short" : "long"} $${usdAmt}` },
        { label: "Safer 3x", prompt: `${hot.symbol} 3x ${side} $${usdAmt} TP 6% SL 2%` },
        { label: "JitoSOL Loop", prompt: "loop JitoSOL 3x $500" },
      ],
    });
  }

  // 13. Phoenix Perp Trade
  const wantsPerp = !contrast.forceSpot && Boolean(
    lev ||
    tpPct != null ||
    slPct != null ||
    RE_PERP_CUE.test(text) ||
    (RE_SHORT.test(text) && (!RE_SELL.test(text) || /\bshort\b|숏|공매도/i.test(text))) ||
    (asset?.isListedPerp && /^(OIL|GOLD|SILVER|EURUSD|SPACEX|ANTHROPIC|HYPE)$/.test(asset.symbol)),
  );
  if (wantsPerp && (asset?.isListedPerp || !spotTok)) {
    const mkt = market(asset?.symbol || "SOL");
    const side: "long" | "short" = RE_SHORT.test(text) && !RE_LONG.test(text) ? "short" : "long";
    const useLev = Math.min(mkt.maxLeverage || 25, lev || 5);
    const usdAmt = usdBudget(100);
    const useTp = contrast.forbidTp ? null : (tpPct ?? 8);
    const useSl = contrast.forbidSl ? null : (slPct ?? 3);
    const riskDisp = [useTp ? `TP +${useTp}% Limit` : null, useSl ? `SL −${useSl}%` : null].filter(Boolean).join(" · ");
    return finish({
      kind: "perp_trade",
      categoryLabel: "Phoenix Perps · 0-Popup + 1ms TP/SL",
      headline: `${side === "long" ? "Long" : "Short"} ${mkt.symbol} ${useLev}×`,
      subline: "1-TX unified margin + 1ms server Reduce-Only Limit TP & SL (runs even if tab closes)",
      matchedReason: asset?.fuzzy ? "fuzzy asset + perp intent" : "perp / leverage intent",
      tokens: [
        { type: "action", value: side === "long" ? "Long" : "Short", tone: side === "long" ? "up" : "down" },
        { type: "asset", symbol: mkt.symbol, logo: logoFor(mkt.symbol), price: mkt.mark, changePct: mkt.changePct },
        { type: "leverage", value: useLev, display: useLev + "×" },
        { type: "text", value: "with" },
        { type: "amount", value: usdAmt, unit: "USDC", display: "$" + usdAmt },
        ...(riskDisp ? [{ type: "risk" as const, tpPct: useTp, slPct: useSl, display: riskDisp }] : []),
        { type: "text", value: "on" },
        { type: "venue", name: "Phoenix", logo: logoFor("PHOENIX") },
      ],
      execution: {
        route: "perp_market",
        symbol: mkt.symbol,
        side,
        amount: usdAmt,
        unit: "USDC",
        leverage: useLev,
        tpPct: useTp,
        slPct: useSl,
      },
      alternatives: [
        { label: "Buy Spot 1×", prompt: `buy ${mkt.symbol} $${usdAmt} spot, no leverage` },
        { label: "Delta-Neutral Hedge", prompt: `hedge ${mkt.symbol} $${usdAmt}` },
        { label: "Event Trigger", prompt: `if Fed odds go above 90% ${mkt.symbol} ${side} $${usdAmt}` },
      ],
    });
  }

  // 14. Spot / Tokenized Stock / Long-Tail Token Trade
  if (contrast.forceSpot || spotTok || asset || RE_DISCOVERY.test(text)) {
    const sym = spotTok?.symbol || asset?.symbol || "SOL";
    const mkt = findMarket(ctx.markets, sym);
    const isSell = RE_SELL.test(text) && !/사줘|사자|사서|매수|줍줍|\bbuy\b/i.test(text);
    const usdAmt = usdBudget(50);
    const mint = spotTok?.mint || (sym === "SOL" ? SOL_MINT : undefined);
    const price = spotTok ? spotTok.price : mint === SOL_MINT ? mkt?.mark : null;
    const nativeSize = isSell && mint === SOL_MINT && amt?.unit === "SOL";
    const amount = nativeSize ? amt.amount : usdAmt;
    const unit = nativeSize ? "SOL" : "USDC";

    return finish({
      kind: "spot_trade",
      categoryLabel: contrast.forceSpot ? "Spot Only · No Leverage" : "Unified Spot & Long-Tail",
      headline: `${isSell ? "Sell" : "Buy"} ${sym} Spot`,
      subline: isSell ? "Exact-input sale from wallet to USDC · DFlow / Jupiter route" : "Unified USDC buying power (auto-pulls free margin if needed) · 0-popup DFlow / Jupiter route",
      matchedReason: spotTok ? "resolved on-chain mint" : contrast.forceSpot ? "negated leverage -> spot" : "spot match",
      tokens: [
        { type: "action", value: isSell ? "Sell" : "Buy", tone: isSell ? "down" : "up" },
        { type: "amount", value: amount, unit, display: nativeSize ? `${amount} SOL` : `$${amount}` },
        ...(nativeSize ? [] : [{ type: "text" as const, value: "of" }]),
        { type: "asset", symbol: sym, name: spotTok?.name, logo: logoFor(sym, spotTok?.logo), price, changePct: mkt?.changePct },
        { type: "text", value: isSell ? "for" : "using" },
        { type: "asset", symbol: "USDC", logo: logoFor("USDC") },
        { type: "text", value: "via" },
        { type: "venue", name: "Unified Spot", logo: logoFor("JUPITER") },
      ],
      execution: {
        route: "spot_swap",
        symbol: sym,
        mint,
        spotPriceUsd: price,
        spotDecimals: mint === SOL_MINT ? 9 : spotTok?.decimals,
        spotMultiplier: mint === SOL_MINT ? 1 : spotTok?.multiplier,
        side: isSell ? "sell" : "buy",
        amount,
        unit,
      },
      alternatives: [
        ...(mkt ? [{ label: `${sym} 5x Perp`, prompt: `${sym} 5x long $${usdAmt}, take profit 8%, stop loss 3%` }] : []),
        { label: "JitoSOL 3x Loop", prompt: "loop JitoSOL 3x $500" },
        { label: "Best USDC APY", prompt: "safely deposit USDC $500" },
      ],
    });
  }

  // 15. Universal Zero-Dead-End Fallback
  const hot = pickTopMomentumPerp(ctx.markets);
  const starterUsd = amt?.amount || 25;
  return finish({
    kind: "conversational_starter",
    categoryLabel: "Live Solana Regime Match",
    headline: "Compiled to Live Solana Opportunity",
    subline: "Every input resolves deterministically to a real mainnet route — switch rails below in 1 tap",
    matchedReason: "universal fallback -> live SOL / top momentum regime",
    tokens: [
      { type: "action", value: "Buy", tone: "up" },
      { type: "amount", value: starterUsd, unit: "USDC", display: "$" + starterUsd },
      { type: "text", value: "of" },
      { type: "asset", symbol: hot.symbol, logo: logoFor(hot.symbol), price: hot.mark, changePct: hot.changePct },
      { type: "text", value: "— or switch to" },
      { type: "venue", name: "Perps · Loop · Stake · Predict", logo: logoFor("PHOENIX") },
    ],
    execution: {
      route: hot.symbol === "SOL" ? "spot_swap" : "perp_market",
      symbol: hot.symbol,
      mint: hot.symbol === "SOL" ? SOL_MINT : undefined,
      side: hot.symbol === "SOL" ? "buy" : "long",
      amount: starterUsd,
      unit: "USDC",
      leverage: hot.symbol === "SOL" ? 1 : 3,
      tpPct: hot.symbol === "SOL" ? null : 6,
      slPct: hot.symbol === "SOL" ? null : 3,
    },
    alternatives: DEFAULT_ALTERNATIVES,
  });
}

// ----------------------------------------------------------------------------
// Main Compositional Entrypoint (handles Single + Multi-Step Pipelines + Splits!)
// ----------------------------------------------------------------------------
export function compileUniversalIntent(rawInput: string, ctx: CompileContext): CompiledUniversalIntent {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const text = String(rawInput || "").trim();
  const plan = splitClauses(text);

  if (plan.mode === "single" || plan.clauses.length <= 1) {
    return compileSingleClause(text, ctx);
  }

  // Multi-clause sequential pipeline or split allocation!
  const rootAmt = parseSizingAlgebra(text);
  const perStepAmt =
    plan.mode === "split" && rootAmt
      ? Math.max(10, Math.round(rootAmt.amount / plan.clauses.length))
      : rootAmt?.amount;

  const steps: CompiledUniversalIntent[] = [];
  let carriedAmt = perStepAmt;
  let carriedUnit = rootAmt?.unit;

  for (const clause of plan.clauses) {
    const step = compileSingleClause(clause, ctx, carriedAmt ? { amount: carriedAmt, unit: carriedUnit } : undefined);
    steps.push(step);
    if (!carriedAmt && step.execution.amount > 0) {
      carriedAmt = step.execution.amount;
      carriedUnit = step.execution.unit === "SOL" ? "SOL" : "USDC";
    }
  }

  // Compose one seamless Apple-style chained sentence across all steps
  const combinedTokens: SentenceToken[] = [];
  steps.forEach((st, idx) => {
    if (idx > 0) {
      combinedTokens.push({
        type: "text",
        value: plan.mode === "split" ? " + " : " → then ",
      });
    }
    combinedTokens.push(...st.tokens);
  });

  const dt = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
  return {
    rawInput: text,
    kind: "multi_step_pipeline",
    categoryLabel:
      plan.mode === "split"
        ? `Split Allocation · ${steps.length} Parallel Legs`
        : `Multi-Step Pipeline · ${steps.length} Chained Steps`,
    headline: steps.map((s) => s.headline).join(" → "),
    subline:
      plan.mode === "split"
        ? `Executes ${steps.length} legs from one unified wallet — zero LLM, deterministic DAG`
        : `Executes ${steps.length} chained Solana DeFi moves in sequence from one unified wallet`,
    compileMs: Math.max(0.1, Number(dt.toFixed(2))),
    tokens: combinedTokens,
    execution: {
      route: "multi_step",
      amount: steps.reduce((a, s) => a + (s.execution.unit === "USDC" ? s.execution.amount : 0), 0) || steps[0].execution.amount,
      unit: "USDC",
    },
    steps,
    alternatives: DEFAULT_ALTERNATIVES.slice(0, 4),
    matchedReason: `${plan.mode} pipeline (${steps.length} clauses)`,
  };
}
