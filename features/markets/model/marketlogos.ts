/**
 * The markets we ship a logo file for (public/logos/markets/<SYMBOL>.png). A market listed after the last release
 * is not here, and its logo is asked from the venue straight away instead of from us first: no request that can
 * only fail. features/markets/model/marketlogos.test.ts keeps this list equal to the folder.
 */
export const LOCAL_LOGOS: ReadonlySet<string> = new Set([
  "AAPL", "AAVE", "ADA", "AERO", "AMAT", "AMD", "AMZN", "ANSEM", "ANTHROPIC", "ARB", "ARM", "ASML", "AVAX", "AVGO",
  "BABA", "BNB", "BP", "BTC", "CBRS", "CHIP", "COIN", "COPPER", "CRCL", "CRV", "CRWD", "CRWV", "CSCO", "DELL",
  "DOGE", "DRV", "ENA", "ETH", "EURUSD", "FARTCOIN", "FET", "FIL", "GBPUSD", "GOLD", "GOOGL", "HOOD", "HYPE", "IBM",
  "INTC", "IREN", "JTO", "JUP", "KLAC", "LINK", "LIT", "LLY", "LTC", "MEGA", "MET", "META", "METADAO", "MON",
  "MORPHO", "MRNA", "MRVL", "MSFT", "MSTR", "MU", "NBIS", "NEAR", "NET", "NFLX", "NVDA", "ONDO", "OPEN", "ORCA",
  "ORCL", "ORE", "PANW", "PLTR", "PONS", "PUMP", "QCOM", "QQQ", "RAY", "RENDER", "SILVER", "SKHY", "SKR", "SNDK",
  "SOL", "SPCX", "SPY", "STONK", "SUI", "TAO", "TLT", "TRX", "TSLA", "TSM", "TXN", "UNI", "USDJPY", "VIRTUAL", "VVV",
  "WLD", "WTIOIL", "XLM", "XPL", "XRP", "ZEC", "ZRO", "kBONK", "kPEPE", "kSHIB",
]);

/** Where to ask for a market's logo, in order. Empty: show the first letter. */
export function logoSources(symbol: string, venueLogo?: string | null): string[] {
  const out: string[] = [];
  if (LOCAL_LOGOS.has(symbol)) out.push("/logos/markets/" + encodeURIComponent(symbol) + ".png");
  if (typeof venueLogo === "string" && /^https:\/\//.test(venueLogo)) out.push(venueLogo);
  return out;
}
