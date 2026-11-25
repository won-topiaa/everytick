/**
 * Whether a headline is about a token, and what to search for to find ones that are.
 *
 * A company's name finds its own news. A token's often does not: CARDS finds credit cards, MET the Metropolitan
 * Police, Pump a heat pump, TROLL an ice-hockey taunt (all seen on 2026-11-12, in the tests). So for a token or a
 * crypto market the search is asked for the word in a crypto setting, and each headline must then earn its place:
 *  - it carries the cashtag ($USELESS), or
 *  - it names the token and either comes from a publisher that covers crypto or says a crypto word itself.
 * A ticker that is an everyday word is matched as written, in capitals ("MET", not "Met"). Paid-placement pieces
 * ("price prediction", "best coins to buy", presales) are dropped: they name a token to sell another. So are price
 * pages and converters, which are not stories.
 * Strict on purpose: a wrong headline under a token's name costs more than a missing one. Known miss: a general
 * finance publisher writing about a token without a crypto word in the headline (tests).
 * Nothing here needs the network.
 */
export interface NewsSubject {
  /** the ticker, e.g. "BONK" */
  symbol: string;
  /** the name, e.g. "Bonk"; may equal the ticker */
  name: string;
  /** a token or a crypto market, whose name can be an everyday word; false for a company or a share */
  token: boolean;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const CRYPTO_WORDS = /\b(crypto|cryptocurrency|cryptocurrencies|tokens?|memecoins?|meme coins?|altcoins?|solana|blockchain|defi|airdrops?|on-?chain|dex|nfts?|stablecoins?|web3|binance|coinbase|kraken|bybit|okx|staking|etps?)\b/i;
const PLACED = /\bprice predictions?\b|\b(best|top) (meme ?)?(coins?|crypto)\b|\bcoins? to buy\b|\bpresale\b|\bto buy now\b|\b\d+x\b|\bto explode\b/i;
/** a price page or a converter, not a story: "… Price (USELESS/USD) Today | Live Price, Market Cap & Chart" */
const PRICE_PAGE = /\blive price\b|\bprice charts?\b|\bprice today\b|\/(usd|usdt|eur|gbp|aud)\b|\bconvert\b.+\bto\b|\bmarket cap (&|and) chart\b/i;
/** publishers that cover crypto: a token named by one of these is the token */
const CRYPTO_PUBLISHERS = new Set([
  "coindesk", "cointelegraph", "decrypt", "the block", "blockworks", "cryptoslate", "the defiant", "dl news", "bitcoin.com", "bitcoin.com news", "u.today",
  "coinmarketcap", "cryptopotato", "beincrypto", "ambcrypto", "the cryptonomist", "altcoin buzz", "coingape", "crypto briefing", "newsbtc", "bitcoinist",
  "cryptopolitan", "kucoin", "binance", "coincodex", "coinpedia", "crypto.news", "unchained", "bankless", "the daily hodl", "bitcoin magazine", "coingecko",
  "protos", "cryptonews", "crypto news", "coinspeaker", "finbold", "watcher guru", "coin edition", "cryptobriefing", "solana floor", "solanafloor",
]);

/** A search result's title as Google News gives it, "Headline - Publisher", taken apart. */
export function splitPublisher(title: string): { title: string; publisher: string | null } {
  const at = title.lastIndexOf(" - ");
  if (at < 12) return { title, publisher: null };
  const publisher = title.slice(at + 3).trim();
  // a publisher's name is short and is not a sentence
  if (!publisher || publisher.length > 40 || /[.!?]$/.test(publisher) || publisher.split(/\s+/).length > 6) return { title, publisher: null };
  return { title: title.slice(0, at).trim(), publisher };
}
export const cryptoPublisher = (source: string | null | undefined) => !!source && CRYPTO_PUBLISHERS.has(source.trim().toLowerCase());

/** The ticker as written (capitals), unless it is too short to mean anything on its own. */
function hasTicker(title: string, symbol: string): boolean {
  const s = symbol.trim();
  return s.length >= 3 && new RegExp("(^|[^A-Za-z0-9$])" + escape(s.toUpperCase()) + "(?![A-Za-z0-9])").test(title);
}
function hasCashtag(title: string, symbol: string): boolean {
  const s = symbol.trim();
  return s.length >= 2 && new RegExp("\\$" + escape(s) + "(?![A-Za-z0-9])", "i").test(title);
}
/** The name in any case — unless the name is just the ticker in capitals, which only counts as written. */
function hasName(title: string, s: NewsSubject): boolean {
  const name = s.name.trim();
  if (name.length < 3) return false;
  if (name === name.toUpperCase() && !/\s/.test(name)) return hasTicker(title, name);
  return new RegExp("(^|[^A-Za-z0-9])" + escape(name) + "(?![A-Za-z0-9])", "i").test(title);
}

/** Whether a headline (its title without the publisher, and who published it) is about the subject. */
export function aboutSubject(title: string, source: string | null, s: NewsSubject): boolean {
  if (!s.token) return hasName(title, s) || hasTicker(title, s.symbol);
  if (PLACED.test(title) || PRICE_PAGE.test(title)) return false;
  if (hasCashtag(title, s.symbol)) return true;
  if (!hasName(title, s) && !hasTicker(title, s.symbol)) return false;
  return cryptoPublisher(source) || CRYPTO_WORDS.test(title);
}

/**
 * What to ask a news search for. A company: its name. A token: its name or cashtag, in a crypto setting, so the
 * search itself returns fewer credit cards and heat pumps for the filter to throw away.
 */
export function searchFor(s: NewsSubject): string {
  const name = s.name.trim() || s.symbol.trim();
  if (!s.token) return name;
  const sym = s.symbol.trim().toUpperCase();
  const who = sym && sym !== name.toUpperCase() ? '("' + name + '" OR "$' + sym + '")' : '("' + name + '" OR "$' + (sym || name.toUpperCase()) + '")';
  return who + " (crypto OR token OR Solana OR memecoin)";
}

/** Bing News: its links go through a click counter that carries the story's own address as `url`; that is the one kept. */
export function bingLink(link: string): string {
  try { const u = new URL(link); const real = u.searchParams.get("url"); return real && /^https?:\/\//.test(real) ? real : link; } catch { return link; }
}
