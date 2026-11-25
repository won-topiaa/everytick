import test from "node:test";
import assert from "node:assert/strict";
import { aboutSubject, bingLink, cryptoPublisher, searchFor, splitPublisher, type NewsSubject } from "./newsfilter.ts";

const token = (symbol: string, name = symbol): NewsSubject => ({ symbol, name, token: true });
const company = (symbol: string, name: string): NewsSubject => ({ symbol, name, token: false });
/** a search result as it arrives: "Headline - Publisher" */
const about = (raw: string, s: NewsSubject, feed: string | null = null) => { const { title, publisher } = splitPublisher(raw); return aboutSubject(title, feed || publisher, s); };

// every headline below was returned for these tokens on 2026-11-12

test("an everyday word finds everyday news, and none of it is kept", () => {
  for (const [raw, s] of [
    ["Imprint raises $130M at $1.9B valuation to power retail loyalty cards - Dealroom", token("CARDS", "Collector Crypt")],
    ["In Demand Understocked Cards & Sealed Products - 11/11/26 - TCGplayer", token("CARDS", "Collector Crypt")],
    ["CT woman accused of embezzling $240K from employer, using it for credit cards and mortgage payments - WFSB", token("CARDS")],
    ["Jets pull the perfect troll job after Devils’ Connor Hellebuyck benching - Yardbarker", token("TROLL")],
    ["To troll or not to troll - Le Mauricien", token("TROLL")],
    ["Man Utd’s useless owners mean Mauricio Pochettino can instantly get whatever he wants - The Sun", token("USELESS", "Useless")],
    ["Green Council Leader Flies Halfway Around the World for Useless Climate Conference - Guido Fawkes", token("USELESS", "Useless")],
    ["Met ‘failed to flag risks to man who died on bail as records kept on paper’ - Rayo", token("MET", "Meteora")],
    ["Met Éireann forecasts subzero temperatures as Ireland braces for bitter cold snap - Ireland Live", token("MET", "Meteora")],
    ["Seth Meyers Questions Trump’s Claim He and Biden Could’ve Been Good Friends - TheWrap", token("MET", "Meteora")],
    ["Ariana Grande Takes Socks and Pumps Trend for a Spin in Ballet-Inspired Shoes in New York - WWD", token("PUMP", "Pump")],
    ["Cooper & Hunter Debuts Inverter A/C, Heat Pump Units - ACHR News", token("PUMP", "Pump")],
    ["Roto Pumps to lend up to ₹10 crore to loss-making solar unit - Dealroom", token("PUMP", "Pump")],
    ["Amazon Prime Air Receives First SAIL 4 Approval From UK Air Authority - Dronelife", token("PRIME")],
    ["Israel Election 2026 live updates - The Jerusalem Post", token("PRIME")],
    ["Six Ways to Celebrate National Pickle Day - Jupiter Magazine", token("JUP", "Jupiter")],
    ["One Light-Day From Home: Voyager 1 Keeps Going - Saint Louis Science Center", token("JUP", "Jupiter")],
    ["Aurora Gaming sweep Pixel Lumina to reach Europe Qualifier 1 final after BONK disqualification - Esports.gg", token("BONK", "Bonk")],
  ] as const) assert.equal(about(raw, s), false, raw);
});

test("the same tokens' own news is kept", () => {
  for (const [raw, s, feed] of [
    ["Pump.fun Price Forecast: PUMP rises despite subdued retail demand - CoinDesk", token("PUMP", "Pump"), null],
    ["Look at this monthly and weekly on $USELESS 👀 Monthly Octo - KuCoin", token("USELESS", "Useless"), null],
    ["Pudgy Penguins (PENGU) Drops 7% Amid Weak Altcoin Market - CoinMarketCap", token("PENGU", "Pudgy Penguins"), null],
    ["Pudgy Penguins Token Trends High And Expands Beyond NFTs - Altcoin Buzz", token("PENGU", "Pudgy Penguins"), null],
    ["Pudgy Penguins Price Rebounds But Bears Control Momentum - The Cryptonomist", token("PENGU", "Pudgy Penguins"), null],
    ["Solana's Jupiter Expands Beyond Trading With Token Baskets, Yield Vaults and New Portfolio", token("JUP", "Jupiter"), "Decrypt"],
    ["Meteora's MET token unlock draws traders ahead of Friday - The Block", token("MET", "Meteora"), null],
    ["Collector Crypt's CARDS jumps as Pokémon pack sales hit a record - Blockworks", token("CARDS", "Collector Crypt"), null],
    ["Sweden lists a BONK ETP on Nasdaq Stockholm - Reuters", token("BONK", "Bonk"), null],
  ] as const) assert.equal(about(raw, s, feed), true, raw);
});

test("known miss: a finance publisher with no crypto word in the headline is not trusted with an everyday word", () => {
  // this one was about the token; "MET" in a finance headline is as often MetLife, so the rule stays strict
  assert.equal(about("Pump.fun Price Forecast: PUMP rises despite subdued retail demand - FXStreet", token("PUMP", "Pump")), false);
});

test("pieces placed to sell another coin are dropped even when they name the token", () => {
  for (const raw of [
    "BONK Price Prediction: Sweden's BONK ETP Adds a New Market Story as Remittix Earn Brings Weekly Rewards - CoinCodex",
    "Bonk Price Prediction: Can BONK Turn Its 4.4% Bounce Into a Run While Pepeto Passes $11.3M Raised - Cryptopolitan",
    "Pros and Cons of Best Meme Coins to Buy: Apeing, SHIB, PEPE, BONK and WIF Reviewed - openPR.com",
    "This presale could 100x as BONK cools - Coinpedia",
  ]) assert.equal(about(raw, token("BONK", "Bonk")), false, raw);
});

test("price pages, converters and round-ups are not stories", () => {
  for (const [raw, s] of [
    ["Useless Coin Price (USELESS/USD) Today | Live Price, Market Cap & Chart - Binance", token("USELESS", "Useless")],
    ["Troll Coin Price (TROLL/USD) Today | Live Price, Market Cap & Chart - Binance", token("TROLL")],
    ["PRIME Price: $PRIME/USD Live Price Chart, Market Cap & News Today - CoinGecko", token("PRIME")],
    ["Prime Token (PRIME) Price Today | PRIME Live Price Charts - Revolut", token("PRIME")],
    ["PRIME to EUR: Convert Prime Token (PRIME) to Euros (EUR) - Revolut", token("PRIME")],
    ["Prime Token Price: PRIME/AUD - Revolut", token("PRIME")],
    ["5 Top Crypto to Watch After a Mystery 192% JCT Pump Has Traders Hunting the Next Mover - openPR.com", token("PUMP", "Pump")],
    ["Next Crypto to Explode: PIEVERSE Jumps 48%, JUP Climbs, but the 1000x Talk Follows Pepeto - openPR.com", token("JUP", "Jupiter")],
  ] as const) assert.equal(about(raw, s), false, raw);
  // and the stories that came back beside them stay
  for (const [raw, s] of [
    ["Solana-Based Memecoin TROLL Rebounds 20% but Remains Down 27% Over 30 Days - Cryptonews.net", token("TROLL")],
    ["Morpho draws over $450 million in deposits for PRIME-backed markets in 100 days - Crypto Briefing", token("PRIME")],
    ["Pump.fun Adds Cross Margin to Hyperliquid-Powered Perps - The Defiant", token("PUMP", "Pump")],
    ["Collector Crypt: Coinbase lists token under CARD ticker - 06 Nov 2026 - TradingView", token("CARDS", "Collector Crypt")],
    ["USELESS Price Analysis: Solana Memecoin Flashes 50% Crash Potential - Yahoo Finance", token("USELESS", "Useless")],
    ["Jupiter launches four products to expand beyond trading - CoinDesk", token("JUP", "Jupiter")],
    ["Pudgy Penguins Price: Bearish Trend Dominates - The Cryptonomist", token("PENGU", "Pudgy Penguins")],
  ] as const) assert.equal(about(raw, s), true, raw);
});

test("a ticker that is a word counts only as written; a cashtag in any case", () => {
  const met = token("MET", "Meteora");
  assert.equal(aboutSubject("MET rallies as Solana DEX volumes climb", null, met), true);
  assert.equal(aboutSubject("Met rallies as Solana DEX volumes climb", null, met), false);
  assert.equal(aboutSubject("Why $met could matter", null, met), true);
  assert.equal(aboutSubject("GOMET token launches on Solana", null, met), false);      // inside another word
  assert.equal(aboutSubject("COMET crypto fund opens", null, met), false);
  // a name that is only the ticker is held to the same rule: "Ripple Prime" is not PRIME
  assert.equal(aboutSubject("Ripple Prime head Marc Asch to step down, Noel Kimmel named successor", "CoinDesk", token("PRIME")), false);
  assert.equal(aboutSubject("PRIME holders vote on fee switch", "CoinDesk", token("PRIME")), true);
  // too short to mean anything alone
  assert.equal(aboutSubject("AI token sector rallies", null, token("AI")), false);
  assert.equal(aboutSubject("$AI token sector rallies", null, token("AI")), true);
});

test("a company is found by its name, with no crypto setting asked of it", () => {
  const a = company("ANTHROPIC", "Anthropic");
  assert.equal(aboutSubject("Anthropic Sets IPO Price Range at $70 to $78, Valuing Company at Up to $1.4 Trillion", "Decrypt", a), true);
  assert.equal(aboutSubject("Anthropic price prediction after the IPO", "Reuters", a), true);     // not our business to judge a company's coverage
  assert.equal(aboutSubject("OpenAI ships a new model", "Reuters", a), false);
  assert.equal(aboutSubject("NVDA beats on revenue", null, company("NVDA", "NVIDIA")), true);
});

test("the publisher is the short name after the last dash, and only that", () => {
  assert.deepEqual(splitPublisher("Pump.fun Price Forecast: PUMP rises despite subdued retail demand - FXStreet"), { title: "Pump.fun Price Forecast: PUMP rises despite subdued retail demand", publisher: "FXStreet" });
  assert.deepEqual(splitPublisher("In Demand Understocked Cards & Sealed Products - 11/11/26 - TCGplayer").publisher, "TCGplayer");
  assert.equal(splitPublisher("Bitcoin slides").publisher, null);
  assert.equal(splitPublisher("Short - X").publisher, null);                                       // nothing left to be a headline
  assert.equal(splitPublisher("Markets wrap - stocks fell and then they rose again on the day.").publisher, null);
  assert.equal(cryptoPublisher("The Cryptonomist"), true); assert.equal(cryptoPublisher(" coindesk "), true);
  assert.equal(cryptoPublisher("WWD"), false); assert.equal(cryptoPublisher(null), false);
});

test("what is searched for: a company by name, a token in a crypto setting", () => {
  assert.equal(searchFor(company("ANTHROPIC", "Anthropic")), "Anthropic");
  assert.equal(searchFor(token("MET", "Meteora")), '("Meteora" OR "$MET") (crypto OR token OR Solana OR memecoin)');
  assert.equal(searchFor(token("TROLL")), '("TROLL" OR "$TROLL") (crypto OR token OR Solana OR memecoin)');
  assert.equal(searchFor(token("", "Useless")), '("Useless" OR "$USELESS") (crypto OR token OR Solana OR memecoin)');
});

test("a Bing News link is the story's own address, taken out of Bing's click counter", () => {
  assert.equal(bingLink("http://www.bing.com/news/apiclick.aspx?ref=FexRss&aid=&tid=abc&url=https%3a%2f%2fwww.reuters.com%2ftech%2fnvidia-1&c=1&mkt=en-us"), "https://www.reuters.com/tech/nvidia-1");
  assert.equal(bingLink("https://example.com/a"), "https://example.com/a");
  assert.equal(bingLink("http://www.bing.com/news/apiclick.aspx?url=javascript%3aalert(1)"), "http://www.bing.com/news/apiclick.aspx?url=javascript%3aalert(1)");
  assert.equal(bingLink("not a url"), "not a url");
});
